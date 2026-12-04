import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { makeRepo, makeEmptyDir, writeFiles, git, run } from "./helpers.mjs";
import { FactoryError } from "../scripts/lib/errors.mjs";
import { loadConfig, detectVerify, initProject } from "../scripts/lib/config.mjs";

function writeConfig(repo, obj) {
  mkdirSync(join(repo, ".factory"), { recursive: true });
  writeFileSync(join(repo, ".factory/factory.json"), JSON.stringify(obj));
}

test("loadConfig returns defaults when no file", () => {
  const cfg = loadConfig(makeRepo());
  assert.equal(cfg.limits.maxFixRounds, 2);
  assert.equal(cfg.gates.spec, false);
  assert.equal(cfg.gates.merge, false);
  assert.equal(cfg.git.integrationBranch, "factory/integration");
  assert.equal(cfg.agent.command, null);
});

test("loadConfig merges the file over defaults", () => {
  const repo = makeRepo();
  writeConfig(repo, { limits: { taskUsd: 3 } });
  const cfg = loadConfig(repo);
  assert.equal(cfg.limits.taskUsd, 3);
  assert.equal(cfg.limits.runUsd, 25);
});

test("loadConfig rejects bad values with code bad_config", () => {
  const repo = makeRepo();
  writeConfig(repo, { limits: { taskUsd: -1 } });
  assert.throws(() => loadConfig(repo), (e) => e instanceof FactoryError && e.code === "bad_config");
  writeConfig(repo, { gates: { spec: "yes" } });
  assert.throws(() => loadConfig(repo), (e) => e.code === "bad_config");
  const repo2 = makeRepo();
  mkdirSync(join(repo2, ".factory"));
  writeFileSync(join(repo2, ".factory/factory.json"), "{not json");
  assert.throws(() => loadConfig(repo2), (e) => e.code === "bad_config");
});

test("detectVerify reads package.json scripts", () => {
  const repo = makeRepo({ "package.json": JSON.stringify({ scripts: { test: "x", lint: "y" } }) });
  assert.deepEqual(detectVerify(repo), { setup: null, test: "npm test", lint: "npm run lint", build: null });
  writeFiles(repo, { "package-lock.json": "{}" });
  assert.equal(detectVerify(repo).setup, "npm ci");
});

test("detectVerify ignores the npm init placeholder test script", () => {
  const repo = makeRepo({
    "package.json": JSON.stringify({ scripts: { test: 'echo "Error: no test specified" && exit 1' } }),
  });
  assert.equal(detectVerify(repo).test, null);
});

test("detectVerify finds python, cargo and make", () => {
  assert.equal(detectVerify(makeRepo({ "pyproject.toml": "[project]\n" })).test, "python -m pytest");
  assert.equal(detectVerify(makeRepo({ "Cargo.toml": "[package]\n" })).test, "cargo test");
  assert.equal(detectVerify(makeRepo({ Makefile: "test:\n\techo hi\n" })).test, "make test");
  assert.equal(detectVerify(makeRepo()).test, null);
});

test("init in an empty dir makes a git repo with a first commit and excludes .factory", () => {
  const dir = makeEmptyDir();
  initProject(dir);
  assert.equal(run(dir, "git", ["rev-parse", "HEAD"]).code, 0);
  assert.match(readFileSync(join(dir, ".git/info/exclude"), "utf8"), /^\.factory\/$/m);
  assert.equal(existsSync(join(dir, ".gitignore")), false);
  assert.equal(existsSync(join(dir, ".factory/factory.json")), true);
});

test("init in an existing repo leaves the user's branch and tree untouched", () => {
  const repo = makeRepo();
  const head = git(repo, "rev-parse", "HEAD");
  const result = initProject(repo);
  assert.equal(git(repo, "status", "--porcelain"), "");
  assert.equal(git(repo, "rev-parse", "HEAD"), head);
  assert.equal(git(repo, "branch", "--show-current"), "main");
  assert.ok(result.created.length > 0);
});

test("init creates the integration branch from HEAD without switching", () => {
  const repo = makeRepo();
  initProject(repo);
  assert.equal(git(repo, "rev-parse", "factory/integration"), git(repo, "rev-parse", "main"));
  assert.equal(git(repo, "branch", "--show-current"), "main");
});

test("init refuses a dirty tree and a detached HEAD", () => {
  const dirty = makeRepo();
  writeFiles(dirty, { "wip.txt": "x" });
  assert.throws(() => initProject(dirty), (e) => e.code === "dirty_tree");
  const detached = makeRepo();
  git(detached, "checkout", "-q", "--detach");
  assert.throws(() => initProject(detached), (e) => e.code === "detached_head");
});

test("init refuses a non-empty folder that is not a repo", () => {
  const dir = makeEmptyDir();
  writeFiles(dir, { "a.txt": "x" });
  assert.throws(() => initProject(dir), (e) => e.code === "not_a_repo");
});

test("init fills verify from the project and is idempotent", () => {
  const repo = makeRepo({ "package.json": JSON.stringify({ scripts: { test: "x" } }) });
  initProject(repo);
  const file = join(repo, ".factory/factory.json");
  assert.equal(JSON.parse(readFileSync(file, "utf8")).verify.test, "npm test");
  writeFileSync(file, JSON.stringify({ limits: { taskUsd: 1 } }));
  assert.deepEqual(initProject(repo).created, []);
  assert.equal(JSON.parse(readFileSync(file, "utf8")).limits.taskUsd, 1);
});

test("loadConfig rejects a blank verify command and accepts an array agent.command", () => {
  const repo = makeRepo();
  writeConfig(repo, { verify: { test: "   " } });
  assert.throws(() => loadConfig(repo), (e) => e.code === "bad_config");
  writeConfig(repo, { agent: { command: ["/usr/bin/env", "node"] } });
  assert.deepEqual(loadConfig(repo).agent.command, ["/usr/bin/env", "node"]);
  writeConfig(repo, { agent: { command: [1, 2] } });
  assert.throws(() => loadConfig(repo), (e) => e.code === "bad_config");
});

test("loadConfig has ship defaults that keep it off, and validates the ship block", () => {
  const repo = makeRepo();
  const ship = loadConfig(repo).ship;
  assert.deepEqual(ship, { enabled: false, remote: "origin", base: null, draft: true, expectOwner: null, expectHost: "github.com", expectAccount: null, secretScan: true, ghCommand: "gh" });
  writeConfig(repo, { ship: { enabled: true, expectOwner: "acme", ghCommand: ["/usr/bin/env", "gh"] } });
  const merged = loadConfig(repo).ship;
  assert.equal(merged.enabled, true);
  assert.equal(merged.remote, "origin");
  for (const bad of [{ enabled: "yes" }, { remote: "" }, { draft: 1 }, { base: 5 }, { expectOwner: "" }, { expectHost: "" }, { expectAccount: "" }, { ghCommand: [1] }, { ghCommand: "" }]) {
    writeConfig(repo, { ship: bad });
    assert.throws(() => loadConfig(repo), (e) => e.code === "bad_config", JSON.stringify(bad));
  }
});
