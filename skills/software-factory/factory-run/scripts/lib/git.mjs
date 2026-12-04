// Every git call in the factory goes through git(): an argument array, no shell.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { FactoryError } from "./errors.mjs";

export function git(cwd, args, opts = {}) {
  // GIT_TERMINAL_PROMPT=0: an unattended run must fail on a missing credential, never wait for a person at /dev/tty.
  const r = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
  if (r.error) throw new FactoryError("git_missing", `cannot run git: ${r.error.message}`);
  const out = { stdout: r.stdout ?? "", stderr: r.stderr ?? "", code: r.status ?? 1 };
  if (out.code !== 0 && !opts.allowFail) {
    throw new FactoryError("git_failed", `git ${args.join(" ")}: ${out.stderr.trim()}`);
  }
  return out;
}

// Factory commits carry their own identity, never sign, and skip the project's git hooks:
// the factory runs the verify commands itself, and hooks must not run unattended.
const FACTORY_ID = ["-c", "user.name=factory", "-c", "user.email=factory@localhost", "-c", "commit.gpgsign=false"];

const out = (cwd, args) => git(cwd, args).stdout.trim();

export function snapshot(repo) {
  return {
    branch: out(repo, ["branch", "--show-current"]),
    head: out(repo, ["rev-parse", "HEAD"]),
    remotes: out(repo, ["remote", "-v"]),
    dirty: out(repo, ["status", "--porcelain"]) !== "",
  };
}

const worktreesRoot = (repo) => `${resolve(repo)}.factory-worktrees`;
export const worktreePath = (repo, id) => join(worktreesRoot(repo), id);

export function addWorktree(repo, id, branch, base) {
  const path = worktreePath(repo, id);
  if (existsSync(path)) return path;
  mkdirSync(dirname(path), { recursive: true });
  const branchExists = git(repo, ["rev-parse", "--verify", "-q", `refs/heads/${branch}`], { allowFail: true }).code === 0;
  git(repo, branchExists ? ["worktree", "add", path, branch] : ["worktree", "add", "-b", branch, path, base]);
  return path;
}

export function removeWorktree(repo, id) {
  const path = worktreePath(repo, id);
  if (existsSync(path)) git(repo, ["worktree", "remove", "--force", path], { allowFail: true });
  rmSync(path, { recursive: true, force: true });
  git(repo, ["worktree", "prune"], { allowFail: true });
}

// Commits everything in the worktree. Returns false when there was nothing to commit.
export function commitAll(wt, message) {
  git(wt, ["add", "-A"]);
  if (git(wt, ["diff", "--cached", "--quiet"], { allowFail: true }).code === 0) return false;
  git(wt, [...FACTORY_ID, "commit", "-q", "--no-verify", "-m", message]);
  return true;
}

// Renames are reported as a delete plus an add, so a renamed test counts as a deleted test.
export function changedFiles(wt, base) {
  const parts = out(wt, ["diff", "--name-status", "--no-renames", "-z", base, "HEAD"]).split("\0").filter(Boolean);
  const files = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const code = parts[i][0];
    files.push({ path: parts[i + 1], status: code === "A" || code === "D" ? code : "M" });
  }
  return files;
}

export function diffPatch(wt, base) {
  return git(wt, ["diff", "--no-color", "--no-renames", base, "HEAD"]).stdout;
}

const integrationPath = (repo) => join(worktreesRoot(repo), "_integration");

// The integration branch's own worktree, created on first use and reset to a clean checkout each time,
// so the user's checked-out branch and working tree are never touched.
export function integrationWorktree(repo, integration) {
  if (out(repo, ["branch", "--show-current"]) === integration) {
    throw new FactoryError(
      "integration_checked_out",
      `You have ${integration} checked out. Switch to another branch; the factory merges into it in its own worktree.`,
    );
  }
  const path = integrationPath(repo);
  if (!existsSync(path)) {
    mkdirSync(dirname(path), { recursive: true });
    git(repo, ["worktree", "add", path, integration]);
  } else {
    git(path, ["merge", "--abort"], { allowFail: true });
    git(path, ["reset", "--hard", "-q"]);
    git(path, ["clean", "-fdq"]);
  }
  return path;
}

export function mergeIntoIntegration(repo, branch, integration) {
  const path = integrationWorktree(repo, integration);
  const before = out(path, ["rev-parse", "HEAD"]);
  const r = git(path, [...FACTORY_ID, "merge", "--no-ff", "--no-verify", "-m", `factory: merge ${branch}`, branch], { allowFail: true });
  if (r.code !== 0) {
    git(path, ["merge", "--abort"], { allowFail: true });
    return { ok: false, detail: `${r.stdout}${r.stderr}`.trim(), path, before };
  }
  return { ok: true, detail: out(path, ["rev-parse", "HEAD"]), path, before };
}

export function resetIntegration(repo, sha) {
  git(integrationPath(repo), ["reset", "--hard", "-q", sha]);
}
