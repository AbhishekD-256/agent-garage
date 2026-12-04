// The queue loop and the small commands around it (status, unblock, approve, log).
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { FactoryError } from "./errors.mjs";
import { loadConfig, assertInitialised } from "./config.mjs";
import { git, snapshot } from "./git.mjs";
import {
  listTasks,
  nextQueued,
  readState,
  updateState,
  acquireLock,
  releaseLock,
  taskDir,
  appendLog,
} from "./state.mjs";
import { Ledger, checkRails, breakerTripped, clearBreaker } from "./checks.mjs";
import { runTask } from "./stages.mjs";

export { clearBreaker };

function preflight(repo) {
  assertInitialised(repo);
  if (git(repo, ["symbolic-ref", "-q", "HEAD"], { allowFail: true }).code !== 0) {
    throw new FactoryError("detached_head", "HEAD is detached. Check out a branch first.");
  }
  if (snapshot(repo).dirty) {
    throw new FactoryError("dirty_tree", "The working tree has uncommitted changes. Commit or stash them first; the factory never touches your tree.");
  }
}

// Works the queue until it is empty, the budget or the circuit breaker stops it, or (with taskId) one task is done.
export async function runQueue(repo, opts = {}) {
  const config = loadConfig(repo);
  preflight(repo);
  acquireLock(repo);
  const result = { done: [], blocked: [], stoppedBy: "empty", warnings: [], notes: [] };
  try {
    // We hold the lock, so nothing else is running: a task still marked "running" was interrupted.
    for (const t of listTasks(repo)) {
      if (t.status === "running") updateState(repo, t.id, { status: "queued", reason: "resumed after an interrupted run" });
    }
    const ledger = new Ledger(config.limits, { runUsd: 0 });
    for (;;) {
      if (breakerTripped(repo)) {
        result.stoppedBy = "breaker";
        break;
      }
      let task;
      if (opts.taskId) {
        task = readState(repo, opts.taskId);
        if (task.status !== "queued") throw new FactoryError("not_queued", `${task.id} is ${task.status}, not queued.`);
      } else {
        task = nextQueued(repo);
        if (!task) break;
      }
      if (task.reason?.startsWith("depends on")) {
        updateState(repo, task.id, { status: "blocked", reason: task.reason });
        result.blocked.push(task.id);
        continue;
      }
      const before = snapshot(repo);
      let outcome;
      try {
        outcome = await runTask({ repo, id: task.id, config, ledger, onNote: opts.onNote });
      } catch (e) {
        if (e.code === "budget") {
          result.stoppedBy = "budget";
          break;
        }
        throw e;
      }
      const rails = checkRails(before, snapshot(repo));
      if (rails.fatal.length > 0) {
        const message = rails.fatal.join("; ");
        updateState(repo, task.id, { status: "blocked", reason: `rails: ${message}` });
        appendLog(repo, task.id, "run", { event: "rails", fatal: rails.fatal });
        throw new FactoryError("rails", `Stopped: ${message}. Task ${task.id} was marked blocked; check ${repo} before running again.`);
      }
      if (rails.warnings.length > 0) {
        appendLog(repo, task.id, "run", { event: "rails_warning", warnings: rails.warnings });
        result.warnings.push(...rails.warnings.map((w) => `${task.id}: ${w}`));
      }
      (outcome === "done" ? result.done : result.blocked).push(task.id);
      const shipped = outcome === "done" ? readState(repo, task.id) : null;
      if (shipped?.prUrl) {
        const kind = config.ship.draft ? "draft PR" : "PR";
        result.notes.push(`${task.id}: ${kind} ${shipped.prUrl} (as ${shipped.ship?.account ?? "unknown"} on ${shipped.ship?.repo ?? shipped.ship?.remote})`);
      }
      if (opts.taskId) {
        result.stoppedBy = "task";
        break;
      }
    }
  } finally {
    releaseLock(repo);
  }
  return result;
}

// Opens the PR for a task that finished while ship was off, or retries one that is blocked at ship.
export async function reship(repo, id, opts = {}) {
  const config = loadConfig(repo);
  if (!config.ship.enabled) throw new FactoryError("ship_disabled", 'Turn on "ship.enabled" in .factory/factory.json first.');
  const t = readState(repo, id);
  if (t.prUrl) throw new FactoryError("already_shipped", `${id} already has a PR: ${t.prUrl}`);
  const waiting = t.status === "blocked" && t.stage === "ship";
  const finished = t.status === "done" && !(t.reason ?? "").startsWith("split into");
  if (!waiting && !finished) {
    throw new FactoryError("not_shippable", `${id} is ${t.status}${t.stage ? ` at ${t.stage}` : ""}; only finished tasks, or ones blocked at ship, can be shipped.`);
  }
  updateState(repo, id, { status: "queued", stage: "ship", reason: null });
  return runQueue(repo, { taskId: id, onNote: opts.onNote });
}

export function unblock(repo, id) {
  const t = readState(repo, id);
  if (t.status !== "blocked") throw new FactoryError("not_blocked", `${id} is ${t.status}, not blocked.`);
  updateState(repo, id, { status: "queued", reason: null, fixRounds: 0 });
}

export function approve(repo, id) {
  const t = readState(repo, id);
  const m = (t.reason ?? "").match(/^awaiting approval: (spec|merge)$/);
  if (t.status !== "blocked" || !m) throw new FactoryError("not_waiting", `${id} is not waiting for approval.`);
  updateState(repo, id, { status: "queued", reason: null, approvals: { [m[1]]: true } });
}

const usd = (n) => `$${n.toFixed(2)}`;

function line(t) {
  const stage = t.stage && t.status !== "done" ? ` (${t.stage})` : "";
  const reason = t.reason ? `  — ${t.reason}` : "";
  const pr = t.prUrl ? `  PR: ${t.prUrl}` : "";
  return `${t.id}  ${t.status}${stage}  ${usd(t.costUsd)}${pr}${reason}`;
}

export function statusText(repo, taskId) {
  if (taskId) {
    const t = readState(repo, taskId);
    const deps = t.dependsOn.length ? `\n  depends on: ${t.dependsOn.join(", ")}` : "";
    return `${line(t)}\n  fix rounds used: ${t.fixRounds}${deps}\n  files: ${taskDir(repo, taskId)}`;
  }
  const tasks = listTasks(repo);
  const out = [];
  if (breakerTripped(repo)) out.push("Queue paused: the circuit breaker tripped (3 failed integrations in 24 hours). Run `factory unblock --breaker` once you have looked.");
  if (tasks.length === 0) out.push("No tasks. Add one with `factory add \"<idea>\"`.");
  else {
    const counts = {};
    for (const t of tasks) counts[t.status] = (counts[t.status] ?? 0) + 1;
    const total = tasks.reduce((s, t) => s + t.costUsd, 0);
    out.push(`${tasks.length} task(s): ${Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(", ")}; spent ${usd(total)}`);
    out.push(...tasks.map(line));
  }
  return out.join("\n");
}

export function logText(repo, id) {
  const dir = join(taskDir(repo, id), "log");
  if (!existsSync(dir)) return "";
  return readdirSync(dir)
    .sort()
    .map((f) => readFileSync(join(dir, f), "utf8"))
    .join("");
}
