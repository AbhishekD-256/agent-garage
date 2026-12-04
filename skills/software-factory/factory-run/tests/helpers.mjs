// Test helpers: temporary git repos. All dirs live under one root that is removed on exit.
import { mkdtempSync, writeFileSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { spawnSync } from "node:child_process";

const root = realpathSync(mkdtempSync(join(tmpdir(), "factory-test-")));
process.on("exit", () => rmSync(root, { recursive: true, force: true }));

export function run(cwd, cmd, args) {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8" });
  return { stdout: r.stdout, stderr: r.stderr, code: r.status };
}

export function git(cwd, ...args) {
  const r = run(cwd, "git", args);
  if (r.code !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr}`);
  return r.stdout.trim();
}

export function makeEmptyDir() {
  return realpathSync(mkdtempSync(join(root, "d-")));
}

export function writeFiles(dir, files) {
  for (const [rel, content] of Object.entries(files)) {
    const p = join(dir, rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, content);
  }
}

// A repo on branch "main" with one commit and a local identity.
export function makeRepo(files = { "README.md": "hello\n" }) {
  const dir = makeEmptyDir();
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "user.email", "test@example.com");
  writeFiles(dir, files);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "initial");
  return dir;
}

// ---- stub agent -----------------------------------------------------------------------------
// Runs the pipeline with no model calls. `script` maps stage -> response or [responses by call index].
// Response: { structured_output, cost, actions: [{write:{path,content}} | {delete:path} | {exit:n} | {hang:true} | {raw:text} | {sh:[cmd,...args]}] }
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { DEFAULTS } from "../scripts/lib/config.mjs";

const STUB_PATH = fileURLToPath(new URL("./stub-agent.mjs", import.meta.url));

export function useStub(script) {
  const dir = makeEmptyDir();
  const scriptFile = join(dir, "script.json");
  writeFileSync(scriptFile, JSON.stringify(script));
  process.env.STUB_SCRIPT = scriptFile;
  process.env.STUB_COUNTER = join(dir, "counters");
  process.env.STUB_LOG = join(dir, "requests.jsonl");
  mkdirSync(process.env.STUB_COUNTER, { recursive: true });
  const config = structuredClone(DEFAULTS);
  config.agent.command = [process.execPath, STUB_PATH];
  return {
    config,
    calls: (stage) => {
      try {
        return parseInt(readFileSync(join(process.env.STUB_COUNTER, stage), "utf8"), 10);
      } catch {
        return 0;
      }
    },
    requests: () => {
      try {
        return readFileSync(process.env.STUB_LOG, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
      } catch {
        return [];
      }
    },
  };
}

// ---- a local "remote" and a stub gh -----------------------------------------------------------

const STUB_GH_PATH = fileURLToPath(new URL("./stub-gh.mjs", import.meta.url));

// A bare repository registered as the remote `name`. Returns its path.
export function addBareRemote(repo, name = "origin") {
  const bare = join(makeEmptyDir(), "remote.git");
  git(repo, "init", "-q", "--bare", bare);
  git(repo, "remote", "add", name, bare);
  return bare;
}

// Points config.ship.ghCommand at the stub. opts: auth ("fail"), user, defaultBranch, existingPr, create ("fail").
export function useGh(config, opts = {}) {
  const log = join(makeEmptyDir(), "gh.jsonl");
  process.env.STUB_GH_LOG = log;
  const env = (name, value) => (value === undefined ? delete process.env[name] : (process.env[name] = value));
  env("STUB_GH_AUTH", opts.auth);
  env("STUB_GH_USER", opts.user);
  env("STUB_GH_DEFAULT_BRANCH", opts.defaultBranch);
  env("STUB_GH_EXISTING_PR", opts.existingPr);
  env("STUB_GH_CREATE", opts.create);
  config.ship.ghCommand = [process.execPath, STUB_GH_PATH];
  return {
    env,
    calls: () => {
      try {
        return readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
      } catch {
        return [];
      }
    },
  };
}

// Puts a `git` wrapper first on PATH that records every invocation, then runs the real git.
// Call restore() when done (use try/finally).
export function useGitSpy() {
  const dir = makeEmptyDir();
  const log = join(dir, "git.jsonl");
  const real = run(process.cwd(), "sh", ["-c", "command -v git"]).stdout.trim();
  const wrapper = join(dir, "git");
  writeFileSync(
    wrapper,
    `#!/bin/sh\n${process.execPath} -e 'const f = require("node:fs"); f.appendFileSync(process.argv[1], JSON.stringify(process.argv.slice(2)) + "\\n"); f.appendFileSync(process.argv[1] + ".prompt", String(process.env.GIT_TERMINAL_PROMPT) + "\\n")' "${log}" "$@"\nexec "${real}" "$@"\n`,
    { mode: 0o755 },
  );
  const oldPath = process.env.PATH;
  process.env.PATH = `${dir}:${oldPath}`;
  return {
    restore: () => (process.env.PATH = oldPath),
    promptSettings: () => {
      try {
        return readFileSync(`${log}.prompt`, "utf8").trim().split("\n");
      } catch {
        return [];
      }
    },
    calls: () => {
      try {
        return readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
      } catch {
        return [];
      }
    },
  };
}
