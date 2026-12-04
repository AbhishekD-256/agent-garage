import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, readdirSync, mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { makeRepo } from "./helpers.mjs";
import {
  addTask,
  readState,
  updateState,
  listTasks,
  nextQueued,
  taskDir,
  acquireLock,
  releaseLock,
  appendLog,
} from "../scripts/lib/state.mjs";

const STATE_URL = new URL("../scripts/lib/state.mjs", import.meta.url).href;

test("addTask numbers tasks and stores awkward text byte for byte", () => {
  const repo = makeRepo();
  const awkward = `He said "hi" and 'bye'\n$(rm -rf x) \`ls\` ; && || é 🚀 \\n ${"x".repeat(20000)}`;
  const a = addTask(repo, { text: awkward });
  const b = addTask(repo, { text: "second task here" });
  assert.match(a.id, /^001-/);
  assert.match(b.id, /^002-second-task-here/);
  assert.equal(readFileSync(join(taskDir(repo, a.id), "task.md"), "utf8"), awkward);
});

test("addTask stores kind and dependsOn and defaults to idea and empty", () => {
  const repo = makeRepo();
  const a = addTask(repo, { text: "one" });
  assert.equal(a.kind, "idea");
  assert.deepEqual(a.dependsOn, []);
  assert.equal(a.status, "queued");
  const b = addTask(repo, { text: "two", kind: "spec", dependsOn: [a.id] });
  assert.equal(b.kind, "spec");
  assert.deepEqual(b.dependsOn, [a.id]);
});

test("addTask makes a safe slug from any text", () => {
  const repo = makeRepo();
  assert.match(addTask(repo, { text: "../../etc/passwd; rm -rf /" }).id, /^001-[a-z0-9-]+$/);
  assert.match(addTask(repo, { text: "🚀🚀🚀" }).id, /^002-task$/);
});

test("updateState merges a patch, stamps updatedAt and leaves no temp file", () => {
  const repo = makeRepo();
  const t = addTask(repo, { text: "x" });
  const after = updateState(repo, t.id, { status: "running", stage: "build", costUsd: 0.5 });
  assert.equal(after.status, "running");
  assert.equal(readState(repo, t.id).costUsd, 0.5);
  assert.ok(Date.parse(after.updatedAt) >= Date.parse(t.updatedAt));
  assert.deepEqual(readdirSync(taskDir(repo, t.id)).filter((f) => f.includes(".tmp")), []);
});

test("updateState is atomic: a concurrent reader never sees partial JSON", async () => {
  const repo = makeRepo();
  const t = addTask(repo, { text: "x" });
  const code = `import(${JSON.stringify(STATE_URL)}).then(({updateState}) => {
    for (let i = 0; i < 400; i++) updateState(${JSON.stringify(repo)}, ${JSON.stringify(t.id)}, { costUsd: i, reason: "r".repeat(2000) });
  })`;
  const child = spawn(process.execPath, ["-e", code], { stdio: "ignore" });
  let done = false;
  const exited = new Promise((res) => child.on("exit", () => ((done = true), res())));
  const file = join(taskDir(repo, t.id), "state.json");
  let reads = 0;
  while (!done) {
    JSON.parse(readFileSync(file, "utf8")); // throws on a torn write
    reads++;
    await new Promise((r) => setImmediate(r));
  }
  await exited;
  assert.ok(reads > 0);
  assert.equal(readState(repo, t.id).costUsd, 399);
});

test("listTasks sorts by id", () => {
  const repo = makeRepo();
  addTask(repo, { text: "a" });
  addTask(repo, { text: "b" });
  assert.deepEqual(listTasks(repo).map((t) => t.id.slice(0, 3)), ["001", "002"]);
});

test("nextQueued returns the lowest queued id and skips blocked and done", () => {
  const repo = makeRepo();
  const a = addTask(repo, { text: "a" });
  const b = addTask(repo, { text: "b" });
  const c = addTask(repo, { text: "c" });
  updateState(repo, a.id, { status: "done" });
  updateState(repo, b.id, { status: "blocked", reason: "x" });
  assert.equal(nextQueued(repo).id, c.id);
  updateState(repo, c.id, { status: "done" });
  assert.equal(nextQueued(repo), null);
});

test("nextQueued skips a task whose dependency is queued and flags one whose dependency is blocked", () => {
  const repo = makeRepo();
  const a = addTask(repo, { text: "a" });
  const b = addTask(repo, { text: "b", dependsOn: [a.id] });
  // b waits on a, and a is queued, so a comes first
  assert.equal(nextQueued(repo).id, a.id);
  updateState(repo, a.id, { status: "running" });
  assert.equal(nextQueued(repo), null); // b must wait for a running dependency
  updateState(repo, a.id, { status: "blocked", reason: "nope" });
  const flagged = nextQueued(repo);
  assert.equal(flagged.id, b.id);
  assert.equal(flagged.reason, `depends on ${a.id}`);
  updateState(repo, a.id, { status: "done" });
  const ok = nextQueued(repo);
  assert.equal(ok.id, b.id);
  assert.equal(ok.reason, null);
});

test("acquireLock refuses a live lock and releaseLock frees it", () => {
  const repo = makeRepo();
  acquireLock(repo);
  assert.throws(() => acquireLock(repo), (e) => e.code === "locked");
  releaseLock(repo);
  acquireLock(repo); // free again
  releaseLock(repo);
});

test("acquireLock reclaims a lock left by a dead process or garbage", () => {
  const repo = makeRepo();
  mkdirSync(join(repo, ".factory"), { recursive: true });
  const lock = join(repo, ".factory/run.lock");
  writeFileSync(lock, JSON.stringify({ pid: 999999, startedAt: "x" }));
  acquireLock(repo);
  assert.equal(JSON.parse(readFileSync(lock, "utf8")).pid, process.pid);
  releaseLock(repo);
  assert.equal(existsSync(lock), false);
  writeFileSync(lock, "garbage");
  acquireLock(repo);
  releaseLock(repo);
});

test("appendLog writes one JSON object per line", () => {
  const repo = makeRepo();
  const t = addTask(repo, { text: "x" });
  appendLog(repo, t.id, "build", { event: "start", n: 1 });
  appendLog(repo, t.id, "build", { event: "end", text: "multi\nline" });
  const lines = readFileSync(join(taskDir(repo, t.id), "log/build.jsonl"), "utf8").trim().split("\n");
  assert.equal(lines.length, 2);
  assert.equal(JSON.parse(lines[0]).event, "start");
  assert.equal(JSON.parse(lines[1]).text, "multi\nline");
});
