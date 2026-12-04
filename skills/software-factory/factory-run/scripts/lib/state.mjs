// Task folders, the queue, the run lock and logs. Everything is plain files under .factory/.
import {
  readFileSync,
  writeFileSync,
  renameSync,
  mkdirSync,
  readdirSync,
  existsSync,
  rmSync,
  appendFileSync,
} from "node:fs";
import { join } from "node:path";
import { FactoryError } from "./errors.mjs";

export const factoryDir = (repo) => join(repo, ".factory");
const tasksDir = (repo) => join(factoryDir(repo), "tasks");
const ID_RE = /^\d{3,}-[a-z0-9-]*$/;

export function taskDir(repo, id) {
  if (!ID_RE.test(id)) throw new FactoryError("no_task", `not a task id: ${id}`);
  return join(tasksDir(repo), id);
}

function slugOf(text) {
  const words = text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .slice(0, 5)
    .join("-")
    .slice(0, 30)
    .replace(/-+$/, "");
  return words || "task";
}

function writeJsonAtomic(file, value) {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n");
  renameSync(tmp, file);
}

export function addTask(repo, { text, kind = "idea", dependsOn = [] }) {
  mkdirSync(tasksDir(repo), { recursive: true });
  const existing = readdirSync(tasksDir(repo))
    .map((n) => parseInt(n, 10))
    .filter(Number.isInteger);
  let n = Math.max(0, ...existing) + 1;
  const slug = slugOf(text);
  for (;;) {
    const id = `${String(n).padStart(3, "0")}-${slug}`;
    const dir = join(tasksDir(repo), id);
    try {
      mkdirSync(dir); // exclusive: fails if another process took this number
    } catch (e) {
      if (e.code === "EEXIST") {
        n++;
        continue;
      }
      throw e;
    }
    writeFileSync(join(dir, "task.md"), text);
    const state = {
      id,
      status: "queued",
      stage: null,
      kind,
      dependsOn,
      approvals: {},
      fixRounds: 0,
      costUsd: 0,
      reason: null,
      prUrl: null,
      ship: null,
      updatedAt: new Date().toISOString(),
    };
    writeJsonAtomic(join(dir, "state.json"), state);
    return state;
  }
}

export function readState(repo, id) {
  const file = join(taskDir(repo, id), "state.json");
  if (!existsSync(file)) throw new FactoryError("no_task", `no such task: ${id}`);
  return JSON.parse(readFileSync(file, "utf8"));
}

export function updateState(repo, id, patch) {
  const current = readState(repo, id);
  const next = {
    ...current,
    ...patch,
    approvals: { ...current.approvals, ...(patch.approvals ?? {}) },
    updatedAt: new Date().toISOString(),
  };
  writeJsonAtomic(join(taskDir(repo, id), "state.json"), next);
  return next;
}

export function listTasks(repo) {
  if (!existsSync(tasksDir(repo))) return [];
  return readdirSync(tasksDir(repo))
    .filter((n) => ID_RE.test(n) && existsSync(join(tasksDir(repo), n, "state.json")))
    .sort()
    .map((n) => readState(repo, n));
}

// The lowest queued task that can run now. A queued task whose dependency is blocked is returned
// with `reason` set so the run loop can block it too; one whose dependency is merely waiting is skipped.
export function nextQueued(repo) {
  const tasks = listTasks(repo);
  const byId = new Map(tasks.map((t) => [t.id, t]));
  for (const t of tasks) {
    if (t.status !== "queued") continue;
    const deps = t.dependsOn.map((d) => byId.get(d) ?? { id: d, status: "blocked" });
    const blocked = deps.find((d) => d.status === "blocked");
    if (blocked) return { ...t, reason: `depends on ${blocked.id}` };
    if (deps.every((d) => d.status === "done")) return t;
  }
  return null;
}

const lockFile = (repo) => join(factoryDir(repo), "run.lock");

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
}

function lockHolder(file) {
  try {
    const pid = JSON.parse(readFileSync(file, "utf8")).pid;
    return Number.isInteger(pid) ? pid : null;
  } catch {
    return null; // unreadable or garbage: treat as stale
  }
}

export function acquireLock(repo) {
  mkdirSync(factoryDir(repo), { recursive: true });
  const file = lockFile(repo);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(file, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }), { flag: "wx" });
      return;
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
    }
    const holder = lockHolder(file);
    if (holder && isAlive(holder)) {
      throw new FactoryError("locked", `another factory run is active (pid ${holder})`);
    }
    rmSync(file, { force: true }); // stale lock from a dead process
  }
  throw new FactoryError("locked", "could not take the run lock");
}

export function releaseLock(repo) {
  const file = lockFile(repo);
  const holder = lockHolder(file);
  if (holder === null || holder === process.pid) rmSync(file, { force: true });
}

export function appendLog(repo, id, stage, entry) {
  const dir = join(taskDir(repo, id), "log");
  mkdirSync(dir, { recursive: true });
  appendFileSync(join(dir, `${stage}.jsonl`), JSON.stringify({ ts: new Date().toISOString(), ...entry }) + "\n");
}
