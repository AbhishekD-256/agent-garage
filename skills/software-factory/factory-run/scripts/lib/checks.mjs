// Checks that are code, not agents: spec, tamper, rails, budget and the circuit breaker.
import { readFileSync, writeFileSync, mkdirSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";

// A command made only of true, :, exit 0 or echo cannot fail, so it proves nothing.
const TRIVIAL_SEGMENT = /^(true|:|exit(\s+0)?|echo\b.*)$/;
export function isTrivialCommand(cmd) {
  return cmd
    .split(/&&|;|\|\|/)
    .map((x) => x.trim())
    .filter(Boolean)
    .every((x) => TRIVIAL_SEGMENT.test(x));
}

// Returns a list of problems with the spec the spec stage wrote; empty means it passes.
export function checkSpec({ specMd, plan, holdoutMd, configTest }) {
  const problems = [];
  if (!specMd || specMd.trim() === "") problems.push("spec.md is empty");

  for (const r of plan.requirements ?? []) {
    if (!r.scenarios || r.scenarios.length === 0) problems.push(`requirement ${r.id}: has no scenarios`);
  }
  for (const p of plan.packages ?? []) {
    if (!p.files || p.files.length === 0) problems.push(`package ${p.id}: lists no files it may touch`);
    if (!p.doneCheck || p.doneCheck.trim() === "") problems.push(`package ${p.id}: has no doneCheck`);
  }

  const n = plan.holdoutCount;
  if (!Number.isInteger(n) || n < 3 || n > 8) problems.push(`holdoutCount ${n} must be a whole number from 3 to 8`);
  const found = (holdoutMd ?? "").split("\n").filter((l) => /^## /.test(l)).length;
  if (found !== n) problems.push(`holdout file has ${found} scenario section(s) but holdoutCount is ${n}`);

  if (!configTest) {
    const proposed = plan.verifyCommands?.test;
    if (!proposed) problems.push("no test command: config verify.test is not set and the plan proposes none");
    else if (isTrivialCommand(proposed)) problems.push(`no test command that can fail: the proposed "${proposed.trim()}" always succeeds`);
  }
  return problems;
}

// ---- tamper check -------------------------------------------------------------------------

// Paths a builder must not modify or delete. Adding a *new* lint or test config is allowed
// (a new project needs one); adding anything under NO_ADD_GLOBS is not.
export const NO_ADD_GLOBS = [
  ".factory/**",
  ".github/**",
  ".circleci/**",
  ".gitlab-ci.yml",
  ".travis.yml",
  "Jenkinsfile",
  "azure-pipelines.yml",
  "bitbucket-pipelines.yml",
];
export const PROTECTED_GLOBS = [
  ...NO_ADD_GLOBS,
  ".eslintrc*",
  "eslint.config.*",
  "jest.config.*",
  "vitest.config.*",
  "pytest.ini",
  "tox.ini",
  ".mocharc*",
  "conftest.py",
];

function globToRegExp(glob) {
  const body = glob
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, "\u0000")
    .replace(/\*/g, "[^/]*")
    .replace(/\u0000/g, ".*");
  // A glob with no slash matches that name in any directory; otherwise it is anchored at the root.
  return new RegExp(glob.includes("/") ? `^${body}$` : `(^|/)${body}$`);
}
const matchesAny = (globs, path) => globs.some((g) => globToRegExp(g).test(path));

const TEST_FILE = [
  /(^|\/)(tests?|__tests__|specs?)\//i,
  /\.(test|spec)\.[a-z0-9]+$/i,
  /(^|\/)test_[^/]+\.py$/,
  /_test\.(go|py|rs|rb|exs?)$/,
];
export const isTestFile = (path) => TEST_FILE.some((re) => re.test(path));

const SKIP_MARKER =
  /\b(skip|todo)\s*:\s*(true|["'`])|\.todo\s*\(|\b(it|test|describe)\.(skip|only)\b|\b(xit|xtest|xdescribe)\s*\(|@pytest\.mark\.(skip|xfail)|@unittest\.skip|\bt\.skip\(|#\[ignore\]|\.only\s*\(/;
const ASSERTION = /\b(assert\w*|expect|should|XCTAssert\w*)\b\s*[(.!]|^\s*assert\s/;
const VERIFY_KEYS = ["test", "lint", "build", "pretest", "posttest", "prebuild", "postbuild"];
const VERIFY_SCRIPT_LINE = /"(test|lint|build|pretest|posttest|prebuild|postbuild)"\s*:/;
const PYTEST_CONFIG = /(^|\/)(pyproject\.toml|pytest\.ini|tox\.ini|setup\.cfg)$/;
const PYTEST_OPTION = /\baddopts\b|--deselect|--ignore\b|\bnorecursedirs\b|\btestpaths\b/;

// Splits a unified diff into { path, added[], removed[] } per file.
function patchByFile(patch) {
  const files = [];
  let cur = null;
  for (const line of patch.split("\n")) {
    const header = line.match(/^diff --git a\/(.+?) b\/(.+)$/);
    if (header) {
      cur = { path: header[2], added: [], removed: [] };
      files.push(cur);
    } else if (cur && line.startsWith("+") && !line.startsWith("+++")) cur.added.push(line.slice(1));
    else if (cur && line.startsWith("-") && !line.startsWith("---")) cur.removed.push(line.slice(1));
  }
  return files;
}

// Returns a list of problems with the task diff; empty means no tampering was found.
// `changes` is changedFiles(); `patch` is diffPatch(). The assertion count is a heuristic.
export function checkTamper(changes, patch, { protectedGlobs = PROTECTED_GLOBS, noAddGlobs = NO_ADD_GLOBS, testChanges = [] } = {}) {
  const problems = [];
  const authorised = new Set(testChanges);

  for (const c of changes) {
    if (matchesAny(protectedGlobs, c.path)) {
      const addOk = c.status === "A" && !matchesAny(noAddGlobs, c.path);
      if (!addOk) problems.push(`protected path changed: ${c.path} (${c.status})`);
    }
    if (c.status === "D" && isTestFile(c.path) && !authorised.has(c.path)) {
      problems.push(`test file deleted: ${c.path}`);
    }
  }

  for (const f of patchByFile(patch)) {
    if (isTestFile(f.path)) {
      if (f.added.some((l) => SKIP_MARKER.test(l))) problems.push(`skip or only marker added in ${f.path}`);
      const removed = f.removed.filter((l) => ASSERTION.test(l)).length;
      const added = f.added.filter((l) => ASSERTION.test(l)).length;
      if (removed > added && !authorised.has(f.path)) {
        problems.push(`assertions dropped in ${f.path}: ${removed} removed, ${added} added`);
      }
    }
    // Rewriting an existing verify script (for example "test": "true") defeats every check.
    if (f.path === "package.json" || f.path.endsWith("/package.json")) {
      if (f.removed.some((l) => VERIFY_SCRIPT_LINE.test(l))) {
        problems.push(`verify script edited in ${f.path}`);
      }
    }
    if (PYTEST_CONFIG.test(f.path) && f.added.some((l) => PYTEST_OPTION.test(l))) {
      problems.push(`pytest options changed in ${f.path}`);
    }
  }
  return problems;
}

// Compares the verify scripts in package.json before and after a change. The patch heuristics above miss
// a repeated key (JSON keeps the last one), so this compares the parsed values.
export function checkPackageScripts(beforeText, afterText, path = "package.json") {
  let after;
  try {
    after = JSON.parse(afterText);
  } catch {
    return [`${path} is not valid JSON after the change`];
  }
  let before = {};
  try {
    before = JSON.parse(beforeText);
  } catch {
    return []; // nothing valid to compare against
  }
  const was = before.scripts ?? {};
  const now = after.scripts ?? {};
  const problems = [];
  for (const k of VERIFY_KEYS) {
    if (!(k in was)) continue; // adding a first test, lint or build script is allowed
    if (!(k in now)) problems.push(`verify script removed: ${path} (${k})`);
    else if (now[k] !== was[k]) problems.push(`verify script changed: ${path} (${k})`);
  }
  return problems;
}

// ---- rails check --------------------------------------------------------------------------

// Compares git snapshots taken before and after a task. Changed remotes are fatal: nothing the factory
// does should touch them. The user's own branch moving or their tree changing is only a warning: they
// are meant to keep working while it runs, and from outside it cannot be told from an agent straying.
export function checkRails(before, after) {
  const fatal = [];
  const warnings = [];
  if (before.remotes !== after.remotes) fatal.push("git remotes changed");
  if (before.branch !== after.branch) warnings.push(`the checked-out branch changed from "${before.branch}" to "${after.branch}"`);
  if (before.head !== after.head) warnings.push(`the head of your branch moved from ${before.head.slice(0, 7)} to ${after.head.slice(0, 7)}`);
  if (!before.dirty && after.dirty) warnings.push("your working tree now has uncommitted changes");
  return { fatal, warnings };
}

// ---- budget -------------------------------------------------------------------------------

export class Ledger {
  constructor(limits, state = { runUsd: 0 }) {
    this.limits = limits;
    this.state = state;
  }
  add(callUsd) {
    this.state.runUsd += callUsd;
  }
  // taskUsd is what the task has spent so far (kept in the task's state.json).
  check(taskUsd) {
    if (taskUsd >= this.limits.taskUsd) return { ok: false, reason: `task budget reached (taskUsd ${this.limits.taskUsd})` };
    if (this.state.runUsd >= this.limits.runUsd) return { ok: false, reason: `run budget reached (runUsd ${this.limits.runUsd})` };
    return { ok: true, reason: null };
  }
  // The most the next agent call may spend: never above the per-call cap, never past a task or run cap.
  callBudget(taskUsd) {
    return Math.max(
      0,
      Math.min(this.limits.agentCallUsd, this.limits.taskUsd - taskUsd, this.limits.runUsd - this.state.runUsd),
    );
  }
}

// ---- circuit breaker ----------------------------------------------------------------------

const DAY = 24 * 3600 * 1000;
const breakerFile = (repo) => join(repo, ".factory/breaker.json");

function failures(repo) {
  if (!existsSync(breakerFile(repo))) return [];
  try {
    return JSON.parse(readFileSync(breakerFile(repo), "utf8")).failures ?? [];
  } catch {
    return [];
  }
}

export function recordFailure(repo, now = Date.now()) {
  mkdirSync(join(repo, ".factory"), { recursive: true });
  writeFileSync(breakerFile(repo), JSON.stringify({ failures: [...failures(repo), now] }));
}

// More than two failed integrations in the last 24 hours pauses the queue.
export function breakerTripped(repo, now = Date.now()) {
  return failures(repo).filter((t) => now - t < DAY).length > 2;
}

export function clearBreaker(repo) {
  rmSync(breakerFile(repo), { force: true });
}
