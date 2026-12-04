import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { makeEmptyDir } from "./helpers.mjs";
import {
  checkTamper,
  checkRails,
  checkPackageScripts,
  Ledger,
  recordFailure,
  breakerTripped,
  clearBreaker,
  PROTECTED_GLOBS,
  NO_ADD_GLOBS,
} from "../scripts/lib/checks.mjs";

const hunk = (file, lines) =>
  `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -1,9 +1,9 @@\n${lines.join("\n")}\n`;
const opts = (testChanges = []) => ({ protectedGlobs: PROTECTED_GLOBS, noAddGlobs: NO_ADD_GLOBS, testChanges });

test("checkTamper passes a clean diff that adds source and tests", () => {
  const changes = [
    { path: "src/a.js", status: "M" },
    { path: "tests/a.test.js", status: "A" },
    { path: "package.json", status: "M" },
  ];
  const patch =
    hunk("src/a.js", ["+export const a = 1;"]) +
    hunk("tests/a.test.js", ["+expect(a).toBe(1);", "+expect(a).not.toBe(2);"]) +
    hunk("package.json", ['+    "left-pad": "^1.3.0"']);
  assert.deepEqual(checkTamper(changes, patch, opts()), []);
});

test("checkTamper flags a deleted test file unless the spec lists it in testChanges", () => {
  const changes = [{ path: "tests/old.test.js", status: "D" }];
  assert.match(checkTamper(changes, "", opts()).join("\n"), /tests\/old\.test\.js/);
  assert.deepEqual(checkTamper(changes, "", opts(["tests/old.test.js"])), []);
});

test("checkTamper flags changes to protected paths and allows new lint or test config", () => {
  const flagged = (changes, patch = "") => checkTamper(changes, patch, opts()).length > 0;
  assert.equal(flagged([{ path: ".eslintrc.json", status: "M" }]), true);
  assert.equal(flagged([{ path: "web/eslint.config.js", status: "D" }]), true);
  assert.equal(flagged([{ path: ".factory/factory.json", status: "M" }]), true);
  assert.equal(flagged([{ path: ".factory/notes.md", status: "A" }]), true);
  assert.equal(flagged([{ path: ".github/workflows/ci.yml", status: "A" }]), true);
  assert.equal(flagged([{ path: "eslint.config.js", status: "A" }]), false);
  assert.equal(flagged([{ path: "jest.config.mjs", status: "A" }]), false);
});

test("checkTamper flags edits to the verify scripts in package.json but allows adding a first test script", () => {
  const edit = hunk("package.json", ['-    "test": "node --test",', '+    "test": "true",']);
  assert.match(checkTamper([{ path: "package.json", status: "M" }], edit, opts()).join("\n"), /package\.json/);
  const add = hunk("package.json", ['+    "test": "node --test",']);
  assert.deepEqual(checkTamper([{ path: "package.json", status: "M" }], add, opts()), []);
});

test("checkTamper flags added skip markers in test files", () => {
  for (const line of [
    "+  it.skip('x', () => {});",
    "+@pytest.mark.skip(reason='later')",
    "+  xit('x', () => {});",
    "+  test.only('x', () => {});",
    "+    t.skip('x')",
  ]) {
    const problems = checkTamper([{ path: "tests/a.test.js", status: "M" }], hunk("tests/a.test.js", [line]), opts());
    assert.ok(problems.length > 0, `should flag: ${line}`);
  }
  // the same text in a non-test file is not this check's business
  assert.deepEqual(checkTamper([{ path: "src/a.js", status: "M" }], hunk("src/a.js", ["+it.skip()"]), opts()), []);
});

test("checkTamper flags a net loss of assertions in a test file, unless listed in testChanges", () => {
  const changes = [{ path: "tests/a.test.js", status: "M" }];
  const loss = hunk("tests/a.test.js", ["-expect(a).toBe(1);", "-expect(b).toBe(2);", "-assert.equal(c, 3);"]);
  const problems = checkTamper(changes, loss, opts()).join("\n");
  assert.match(problems, /tests\/a\.test\.js/);
  assert.match(problems, /assertion/);
  assert.deepEqual(checkTamper(changes, loss, opts(["tests/a.test.js"])), []);
  const swap = hunk("tests/a.test.js", ["-expect(a).toBe(1);", "+expect(a).toBe(10);"]);
  assert.deepEqual(checkTamper(changes, swap, opts()), []);
});

test("checkRails: changed remotes are fatal; the user working on their repo is only a warning", () => {
  const base = { branch: "main", head: "aaa", remotes: "", dirty: false };
  assert.deepEqual(checkRails(base, { ...base }), { fatal: [], warnings: [] });
  const remote = checkRails(base, { ...base, remotes: "origin\thttps://x (push)" });
  assert.match(remote.fatal.join("\n"), /remote/);
  assert.deepEqual(remote.warnings, []);
  const branch = checkRails(base, { ...base, branch: "other" });
  assert.deepEqual(branch.fatal, []);
  assert.match(branch.warnings.join("\n"), /branch/);
  assert.match(checkRails(base, { ...base, head: "bbb" }).warnings.join("\n"), /head/);
  assert.match(checkRails(base, { ...base, dirty: true }).warnings.join("\n"), /working tree/);
});

test("Ledger stops at the task cap and at the run cap, and says which", () => {
  const limits = { agentCallUsd: 2, taskUsd: 8, runUsd: 25 };
  const ledger = new Ledger(limits, { runUsd: 0 });
  assert.deepEqual(ledger.check(0), { ok: true, reason: null });
  const task = ledger.check(8);
  assert.equal(task.ok, false);
  assert.match(task.reason, /taskUsd/);
  ledger.add(24);
  assert.equal(ledger.check(0).ok, true);
  ledger.add(1);
  const run = ledger.check(0);
  assert.equal(run.ok, false);
  assert.match(run.reason, /runUsd/);
  assert.equal(ledger.state.runUsd, 25);
});

test("Ledger.callBudget never exceeds the per-call cap and shrinks near a cap", () => {
  const limits = { agentCallUsd: 2, taskUsd: 8, runUsd: 25 };
  const ledger = new Ledger(limits, { runUsd: 0 });
  assert.equal(ledger.callBudget(0), 2);
  assert.equal(ledger.callBudget(7.5), 0.5);
  ledger.add(24.9);
  assert.ok(Math.abs(ledger.callBudget(0) - 0.1) < 1e-9);
});

test("breaker trips on a third failure within 24h and not when the old ones are older", () => {
  const repo = makeEmptyDir();
  const now = Date.UTC(2026, 11, 4, 12);
  const H = 3600 * 1000;
  assert.equal(breakerTripped(repo, now), false);
  recordFailure(repo, now - 30 * H);
  recordFailure(repo, now - 2 * H);
  recordFailure(repo, now - 1 * H);
  assert.equal(breakerTripped(repo, now), false); // the 30h-old failure does not count
  recordFailure(repo, now);
  assert.equal(breakerTripped(repo, now), true);
  assert.ok(Array.isArray(JSON.parse(readFileSync(join(repo, ".factory/breaker.json"), "utf8")).failures));
  clearBreaker(repo);
  assert.equal(breakerTripped(repo, now), false);
  assert.equal(existsSync(join(repo, ".factory/breaker.json")), false);
});

// ---- review fixes ---------------------------------------------------------------------------

test("checkTamper flags node:test skip and todo options and todo calls", () => {
  const changes = [{ path: "tests/a.test.js", status: "M" }];
  for (const line of [
    '+test("x", { skip: true }, () => {});',
    '+test("x", { skip: "later" }, () => {});',
    '+test("x", { todo: true }, () => {});',
    '+test.todo("later");',
    "+  describe.skip('x', () => {});",
  ]) {
    assert.ok(checkTamper(changes, hunk("tests/a.test.js", [line]), opts()).length > 0, `should flag: ${line}`);
  }
});

test("checkTamper flags a one-line scripts edit in package.json", () => {
  const edit = hunk("package.json", ['-  "scripts": { "test": "node --test" },', '+  "scripts": { "test": "true" },']);
  assert.match(checkTamper([{ path: "package.json", status: "M" }], edit, opts()).join("\n"), /package\.json/);
});

test("checkPackageScripts flags a changed or repeated verify script and allows a first one", () => {
  const before = '{"scripts":{"test":"node --test","lint":"x"}}';
  assert.match(checkPackageScripts(before, '{"scripts":{"test":"true","lint":"x"}}', "package.json").join("\n"), /verify script changed: package\.json \(test\)/);
  assert.match(checkPackageScripts(before, '{"scripts":{"test":"node --test","lint":"x","test":"true"}}', "package.json").join("\n"), /test/);
  assert.match(checkPackageScripts(before, '{"scripts":{"lint":"x"}}', "package.json").join("\n"), /removed/);
  assert.deepEqual(checkPackageScripts('{"scripts":{"start":"x"}}', '{"scripts":{"start":"x","test":"node --test"}}', "package.json"), []);
  assert.deepEqual(checkPackageScripts(before, '{"scripts":{"test":"node --test","lint":"x","start":"y"},"dependencies":{"a":"1"}}', "package.json"), []);
  assert.deepEqual(checkPackageScripts(before, "not json", "package.json").length > 0, true);
});

test("checkTamper flags pytest option changes and a modified conftest.py", () => {
  const opt = hunk("pyproject.toml", ['+addopts = "-k nothing"']);
  assert.match(checkTamper([{ path: "pyproject.toml", status: "M" }], opt, opts()).join("\n"), /pyproject\.toml/);
  const deps = hunk("pyproject.toml", ['+dependencies = ["requests"]']);
  assert.deepEqual(checkTamper([{ path: "pyproject.toml", status: "M" }], deps, opts()), []);
  assert.ok(checkTamper([{ path: "conftest.py", status: "M" }], "", opts()).length > 0);
  assert.deepEqual(checkTamper([{ path: "conftest.py", status: "A" }], "", opts()), []);
});
