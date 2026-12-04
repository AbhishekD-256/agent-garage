import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { makeRepo, git as g } from "./helpers.mjs";
import {
  git,
  snapshot,
  worktreePath,
  addWorktree,
  removeWorktree,
  changedFiles,
  diffPatch,
  commitAll,
  mergeIntoIntegration,
  resetIntegration,
} from "../scripts/lib/git.mjs";

function repoWithIntegration() {
  const repo = makeRepo({ "README.md": "line one\nline two\n", "keep.txt": "keep\n", "gone.txt": "gone\n" });
  g(repo, "branch", "factory/integration");
  return repo;
}

test("git() never goes through a shell", () => {
  const repo = makeRepo();
  git(repo, ["rev-parse", "--verify", "-q", "; touch pwned"], { allowFail: true });
  git(repo, ["config", "--get", "$(touch pwned2)"], { allowFail: true });
  assert.equal(existsSync(join(repo, "pwned")), false);
  assert.equal(existsSync(join(repo, "pwned2")), false);
});

test("git() throws FactoryError on failure unless allowFail", () => {
  const repo = makeRepo();
  assert.throws(() => git(repo, ["no-such-command"]), (e) => e.code === "git_failed");
  assert.notEqual(git(repo, ["no-such-command"], { allowFail: true }).code, 0);
});

test("snapshot reports branch, head, remotes and dirty", () => {
  const repo = makeRepo();
  const s1 = snapshot(repo);
  assert.equal(s1.branch, "main");
  assert.equal(s1.head, g(repo, "rev-parse", "HEAD"));
  assert.equal(s1.dirty, false);
  assert.equal(s1.remotes, "");
  writeFileSync(join(repo, "README.md"), "changed\n");
  g(repo, "remote", "add", "origin", "https://example.invalid/x.git");
  const s2 = snapshot(repo);
  assert.equal(s2.dirty, true);
  assert.match(s2.remotes, /origin/);
});

test("addWorktree creates the worktree outside the repo on a new branch from base, and is idempotent", () => {
  const repo = repoWithIntegration();
  const path = addWorktree(repo, "001-x", "factory/001-x", "factory/integration");
  assert.equal(path, worktreePath(repo, "001-x"));
  assert.equal(path.startsWith(repo + "/"), false);
  assert.equal(g(path, "rev-parse", "HEAD"), g(repo, "rev-parse", "factory/integration"));
  assert.equal(g(path, "branch", "--show-current"), "factory/001-x");
  assert.equal(addWorktree(repo, "001-x", "factory/001-x", "factory/integration"), path);
});

test("changedFiles, diffPatch and commitAll report added, modified and deleted files against base", () => {
  const repo = repoWithIntegration();
  const wt = addWorktree(repo, "001-x", "factory/001-x", "factory/integration");
  assert.equal(commitAll(wt, "nothing"), false);
  writeFileSync(join(wt, "new.txt"), "new\n");
  writeFileSync(join(wt, "README.md"), "line one\nline TWO\n");
  rmSync(join(wt, "gone.txt"));
  assert.equal(commitAll(wt, "work"), true);
  assert.equal(commitAll(wt, "again"), false);
  const changes = changedFiles(wt, "factory/integration");
  const by = Object.fromEntries(changes.map((c) => [c.path, c.status]));
  assert.deepEqual(by, { "new.txt": "A", "README.md": "M", "gone.txt": "D" });
  assert.match(diffPatch(wt, "factory/integration"), /\+\+\+ b\/new\.txt/);
  // factory commits carry the factory identity, not the user's
  assert.equal(g(wt, "log", "-1", "--format=%an"), "factory");
});

test("mergeIntoIntegration merges a clean branch and leaves the user's branch and tree untouched", () => {
  const repo = repoWithIntegration();
  const head = g(repo, "rev-parse", "HEAD");
  const wt = addWorktree(repo, "001-x", "factory/001-x", "factory/integration");
  writeFileSync(join(wt, "new.txt"), "new\n");
  commitAll(wt, "work");
  const r = mergeIntoIntegration(repo, "factory/001-x", "factory/integration");
  assert.equal(r.ok, true);
  assert.equal(g(repo, "show", "factory/integration:new.txt"), "new");
  assert.equal(g(repo, "rev-parse", "HEAD"), head);
  assert.equal(g(repo, "branch", "--show-current"), "main");
  assert.equal(g(repo, "status", "--porcelain"), "");
  assert.equal(existsSync(join(repo, "new.txt")), false);
});

test("mergeIntoIntegration reports a conflict without leaving a half-merge", () => {
  const repo = repoWithIntegration();
  const a = addWorktree(repo, "001-a", "factory/001-a", "factory/integration");
  const b = addWorktree(repo, "002-b", "factory/002-b", "factory/integration");
  writeFileSync(join(a, "README.md"), "line one\nfrom A\n");
  writeFileSync(join(b, "README.md"), "line one\nfrom B\n");
  commitAll(a, "a");
  commitAll(b, "b");
  assert.equal(mergeIntoIntegration(repo, "factory/001-a", "factory/integration").ok, true);
  const before = g(repo, "rev-parse", "factory/integration");
  const r = mergeIntoIntegration(repo, "factory/002-b", "factory/integration");
  assert.equal(r.ok, false);
  assert.match(r.detail, /conflict/i);
  assert.equal(g(repo, "rev-parse", "factory/integration"), before);
  assert.equal(g(r.path, "status", "--porcelain"), "");
});

test("resetIntegration returns the integration branch to an earlier commit", () => {
  const repo = repoWithIntegration();
  const wt = addWorktree(repo, "001-x", "factory/001-x", "factory/integration");
  writeFileSync(join(wt, "new.txt"), "new\n");
  commitAll(wt, "work");
  const r = mergeIntoIntegration(repo, "factory/001-x", "factory/integration");
  assert.notEqual(g(repo, "rev-parse", "factory/integration"), r.before);
  resetIntegration(repo, r.before);
  assert.equal(g(repo, "rev-parse", "factory/integration"), r.before);
  assert.equal(readFileSync(join(r.path, "README.md"), "utf8"), "line one\nline two\n");
  assert.equal(existsSync(join(r.path, "new.txt")), false);
});

test("mergeIntoIntegration refuses when the user has the integration branch checked out", () => {
  const repo = repoWithIntegration();
  const wt = addWorktree(repo, "001-x", "factory/001-x", "factory/integration");
  writeFileSync(join(wt, "new.txt"), "new\n");
  commitAll(wt, "work");
  g(repo, "checkout", "-q", "factory/integration");
  assert.throws(
    () => mergeIntoIntegration(repo, "factory/001-x", "factory/integration"),
    (e) => e.code === "integration_checked_out",
  );
});

test("removeWorktree removes the folder", () => {
  const repo = repoWithIntegration();
  const wt = addWorktree(repo, "001-x", "factory/001-x", "factory/integration");
  removeWorktree(repo, "001-x");
  assert.equal(existsSync(wt), false);
  removeWorktree(repo, "001-x"); // removing twice is fine
});
