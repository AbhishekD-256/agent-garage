// Config: defaults (templates/factory.json is the single source), loading, validation,
// verify-command detection and `init`.
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, realpathSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { FactoryError } from "./errors.mjs";
import { git } from "./git.mjs";

const TEMPLATE = fileURLToPath(new URL("../../templates/factory.json", import.meta.url));
export const DEFAULTS = JSON.parse(readFileSync(TEMPLATE, "utf8"));

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

function deepMerge(base, over) {
  if (!isObject(base) || !isObject(over)) return over;
  const out = { ...base };
  for (const [k, v] of Object.entries(over)) out[k] = k in base ? deepMerge(base[k], v) : v;
  return out;
}

function bad(message) {
  throw new FactoryError("bad_config", `.factory/factory.json: ${message}`);
}

function validate(cfg) {
  for (const k of ["agentCallUsd", "taskUsd", "runUsd", "stageMinutes"]) {
    const v = cfg.limits[k];
    if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) bad(`limits.${k} must be a positive number`);
  }
  const rounds = cfg.limits.maxFixRounds;
  if (!Number.isInteger(rounds) || rounds < 0) bad("limits.maxFixRounds must be a whole number, 0 or more");
  for (const k of ["spec", "merge"]) {
    if (typeof cfg.gates[k] !== "boolean") bad(`gates.${k} must be true or false`);
  }
  for (const [k, v] of Object.entries(cfg.models)) {
    if (typeof v !== "string" || !v) bad(`models.${k} must be a non-empty string`);
  }
  if (typeof cfg.git.integrationBranch !== "string" || !/^\S+$/.test(cfg.git.integrationBranch)) {
    bad("git.integrationBranch must be a branch name without spaces");
  }
  for (const [k, v] of Object.entries(cfg.verify)) {
    if (v !== null && (typeof v !== "string" || v.trim() === "")) bad(`verify.${k} must be a command string or null`);
  }
  const ship = cfg.ship;
  for (const k of ["enabled", "draft", "secretScan"]) {
    if (typeof ship[k] !== "boolean") bad(`ship.${k} must be true or false`);
  }
  if (typeof ship.remote !== "string" || !/^\S+$/.test(ship.remote)) bad("ship.remote must be a remote name without spaces");
  if (typeof ship.expectHost !== "string" || !/^\S+$/.test(ship.expectHost)) bad("ship.expectHost must be a host name without spaces");
  for (const k of ["base", "expectOwner", "expectAccount"]) {
    if (ship[k] !== null && (typeof ship[k] !== "string" || !/^\S+$/.test(ship[k]))) bad(`ship.${k} must be a name without spaces, or null`);
  }
  const gh = ship.ghCommand;
  const ghOk = (typeof gh === "string" && gh.trim() !== "") || (Array.isArray(gh) && gh.length > 0 && gh.every((x) => typeof x === "string" && x));
  if (!ghOk) bad("ship.ghCommand must be a command string or an array of strings");
  const cmd = cfg.agent.command;
  const okArray = Array.isArray(cmd) && cmd.length > 0 && cmd.every((x) => typeof x === "string" && x);
  if (cmd !== null && typeof cmd !== "string" && !okArray) bad("agent.command must be null, a string, or an array of strings");
}

export function loadConfig(repo) {
  const file = join(repo, ".factory/factory.json");
  let cfg = structuredClone(DEFAULTS);
  if (existsSync(file)) {
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(file, "utf8"));
    } catch (e) {
      bad(`not valid JSON (${e.message})`);
    }
    if (!isObject(parsed)) bad("must be a JSON object");
    cfg = deepMerge(cfg, parsed);
  }
  validate(cfg);
  return cfg;
}

export function detectVerify(repo) {
  const out = { setup: null, test: null, lint: null, build: null };
  const has = (f) => existsSync(join(repo, f));
  if (has("package.json")) {
    let scripts = {};
    try {
      scripts = JSON.parse(readFileSync(join(repo, "package.json"), "utf8")).scripts ?? {};
    } catch {
      /* unreadable package.json: leave everything null */
    }
    // `npm init` writes a placeholder test script that always fails; it is not a real test command.
    if (typeof scripts.test === "string" && !/no test specified/.test(scripts.test)) out.test = "npm test";
    if (scripts.lint) out.lint = "npm run lint";
    if (scripts.build) out.build = "npm run build";
    if (has("package-lock.json")) out.setup = "npm ci";
  }
  if (!out.test && has("Cargo.toml")) {
    out.test = "cargo test";
    out.build ??= "cargo build";
  }
  if (!out.test && (has("pyproject.toml") || has("pytest.ini"))) out.test = "python -m pytest";
  if (!out.test && has("Makefile") && /^test\s*:/m.test(readFileSync(join(repo, "Makefile"), "utf8"))) {
    out.test = "make test";
  }
  return out;
}

// Commits with a throwaway identity only when git has none configured.
function commitEmpty(repo, message) {
  const hasIdentity =
    git(repo, ["config", "user.name"], { allowFail: true }).code === 0 &&
    git(repo, ["config", "user.email"], { allowFail: true }).code === 0;
  const id = hasIdentity ? [] : ["-c", "user.name=factory", "-c", "user.email=factory@localhost"];
  git(repo, [...id, "commit", "-q", "--allow-empty", "-m", message]);
}

function ensureRepo(repo, created) {
  const top = git(repo, ["rev-parse", "--show-toplevel"], { allowFail: true });
  if (top.code !== 0) {
    const entries = readdirSync(repo).filter((e) => e !== ".factory");
    if (entries.length > 0) {
      throw new FactoryError("not_a_repo", `${repo} has files but is not a git repository. Run git init and commit first.`);
    }
    git(repo, ["init", "-q", "-b", "main"]);
    commitEmpty(repo, "factory: initial commit");
    created.push("git repository");
    return;
  }
  if (realpathSync(top.stdout.trim()) !== realpathSync(repo)) {
    throw new FactoryError("not_a_repo", `${repo} is inside another repository. Run the factory from its root: ${top.stdout.trim()}`);
  }
  const unborn = git(repo, ["rev-parse", "--verify", "-q", "HEAD"], { allowFail: true }).code !== 0;
  if (unborn) {
    if (git(repo, ["status", "--porcelain"]).stdout.trim() !== "") {
      throw new FactoryError("no_commits", "The repository has no commits yet but has files. Make a first commit, then run init again.");
    }
    commitEmpty(repo, "factory: initial commit");
    created.push("first commit");
  }
}

export function initProject(repo) {
  const created = [];
  ensureRepo(repo, created);
  if (git(repo, ["symbolic-ref", "-q", "HEAD"], { allowFail: true }).code !== 0) {
    throw new FactoryError("detached_head", "HEAD is detached. Check out a branch first.");
  }
  if (git(repo, ["status", "--porcelain"]).stdout.trim() !== "") {
    throw new FactoryError("dirty_tree", "The working tree has uncommitted changes. Commit or stash them first; the factory never touches your tree.");
  }

  // Keep .factory/ out of git without editing the user's tracked files.
  const exclude = resolve(repo, git(repo, ["rev-parse", "--git-path", "info/exclude"]).stdout.trim());
  mkdirSync(dirname(exclude), { recursive: true });
  const current = existsSync(exclude) ? readFileSync(exclude, "utf8") : "";
  if (!/^\.factory\/$/m.test(current)) {
    writeFileSync(exclude, `${current}${current && !current.endsWith("\n") ? "\n" : ""}.factory/\n`);
    created.push(".git/info/exclude");
  }

  const cfgFile = join(repo, ".factory/factory.json");
  if (!existsSync(cfgFile)) {
    const cfg = structuredClone(DEFAULTS);
    cfg.verify = detectVerify(repo);
    mkdirSync(dirname(cfgFile), { recursive: true });
    writeFileSync(cfgFile, JSON.stringify(cfg, null, 2) + "\n");
    created.push(".factory/factory.json");
  }

  const branch = loadConfig(repo).git.integrationBranch;
  if (git(repo, ["rev-parse", "--verify", "-q", `refs/heads/${branch}`], { allowFail: true }).code !== 0) {
    git(repo, ["branch", branch]);
    created.push(`branch ${branch}`);
  }
  return { created };
}

// Commands other than `init` need a project that `init` has already set up.
export function assertInitialised(repo) {
  if (!existsSync(join(repo, ".factory/factory.json"))) {
    throw new FactoryError("not_initialised", "This project is not set up. Run `factory init` in the project root first.");
  }
  const branch = loadConfig(repo).git.integrationBranch;
  if (git(repo, ["rev-parse", "--verify", "-q", `refs/heads/${branch}`], { allowFail: true }).code !== 0) {
    throw new FactoryError("not_initialised", `The integration branch ${branch} is missing. Run \`factory init\` again.`);
  }
}
