import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { makeRepo, useStub, useGh, addBareRemote, git as g } from "./helpers.mjs";
import { initProject } from "../scripts/lib/config.mjs";
import { addTask, readState, updateState, acquireLock, releaseLock } from "../scripts/lib/state.mjs";
import { recordFailure, clearBreaker } from "../scripts/lib/checks.mjs";
import { runQueue, statusText, unblock, approve, logText, reship } from "../scripts/lib/run.mjs";
import { OLD_TEST, analysis, script } from "./fixtures.mjs";

const RUN_URL = new URL("../scripts/lib/run.mjs", import.meta.url).href;

// A repo with the factory initialised and the stub agent written into its config file.
function setup({ over = {}, tweak, tasks = 1 } = {}) {
  const repo = makeRepo({ "README.md": "readme\n", "tests/old.test.mjs": OLD_TEST });
  initProject(repo);
  const stub = useStub(script(over));
  stub.config.verify.test = "node --test";
  tweak?.(stub.config);
  writeFileSync(join(repo, ".factory/factory.json"), JSON.stringify(stub.config));
  const ids = Array.from({ length: tasks }, (_, i) => addTask(repo, { text: `task number ${i + 1}` }).id);
  return { repo, stub, ids };
}

const needsInfo = { structured_output: { ...analysis, verdict: "needs-info", questions: ["Which one?"] } };

test("runQueue works the queue in id order and reports done and blocked", async () => {
  const { repo, ids } = setup({ tasks: 2, over: { analyse: [{ structured_output: analysis }, needsInfo] } });
  const r = await runQueue(repo);
  assert.deepEqual(r, { done: [ids[0]], blocked: [ids[1]], stoppedBy: "empty", warnings: [], notes: [] });
  assert.match(g(repo, "show", "factory/integration:greet.mjs"), /hi/);
  assert.equal(existsSync(join(repo, ".factory/run.lock")), false);
});

test("a blocked task does not halt the queue; its dependant is blocked and an independent task still runs", async () => {
  const { repo, ids } = setup({ tasks: 1, over: { analyse: [needsInfo, { structured_output: analysis }] } });
  const dependant = addTask(repo, { text: "needs the first", dependsOn: [ids[0]] }).id;
  const independent = addTask(repo, { text: "stands alone" }).id;
  const r = await runQueue(repo);
  assert.deepEqual(r.done, [independent]);
  assert.deepEqual(r.blocked, [ids[0], dependant]);
  assert.equal(readState(repo, dependant).reason, `depends on ${ids[0]}`);
});

test("runQueue refuses a second runner and releases the lock when it finishes", async () => {
  const { repo } = setup();
  acquireLock(repo);
  await assert.rejects(runQueue(repo), (e) => e.code === "locked");
  releaseLock(repo);
  await runQueue(repo);
  assert.equal(existsSync(join(repo, ".factory/run.lock")), false);
});

test("runQueue refuses a dirty tree, a detached HEAD and an uninitialised repo", async () => {
  const { repo } = setup();
  writeFileSync(join(repo, "wip.txt"), "x");
  await assert.rejects(runQueue(repo), (e) => e.code === "dirty_tree");
  const plain = makeRepo();
  await assert.rejects(runQueue(plain), (e) => e.code === "not_initialised");
  const { repo: repo2 } = setup();
  g(repo2, "checkout", "-q", "--detach");
  await assert.rejects(runQueue(repo2), (e) => e.code === "detached_head");
});

test("runQueue stops at the run budget and leaves the task queued", async () => {
  const { repo, ids } = setup({ tasks: 2, tweak: (c) => (c.limits.runUsd = 0.015) });
  const r = await runQueue(repo);
  assert.equal(r.stoppedBy, "budget");
  assert.equal(readState(repo, ids[0]).status, "queued");
  assert.equal(readState(repo, ids[1]).status, "queued");
  assert.equal(existsSync(join(repo, ".factory/run.lock")), false);
});

test("runQueue stops when the circuit breaker is tripped, and runs again once it is cleared", async () => {
  const { repo, ids } = setup();
  for (let i = 0; i < 3; i++) recordFailure(repo);
  const r = await runQueue(repo);
  assert.equal(r.stoppedBy, "breaker");
  assert.equal(readState(repo, ids[0]).status, "queued");
  clearBreaker(repo);
  assert.deepEqual((await runQueue(repo)).done, [ids[0]]);
});

test("a stage that changes the user's repo fails the rails check and stops the run", async () => {
  const sneaky = { structured_output: analysis, actions: [{ sh: ["git", "remote", "add", "x", "https://example.invalid/x.git"] }] };
  const { repo, ids } = setup({ over: { analyse: sneaky } });
  await assert.rejects(runQueue(repo), (e) => e.code === "rails" && /remote/.test(e.message));
  assert.match(readState(repo, ids[0]).reason, /rails/);
  assert.equal(readState(repo, ids[0]).status, "blocked");
  assert.equal(existsSync(join(repo, ".factory/run.lock")), false);
});

test("gates stop a task until it is approved", async () => {
  const { repo, ids } = setup({ tweak: (c) => (c.gates.spec = true) });
  assert.deepEqual((await runQueue(repo)).blocked, [ids[0]]);
  assert.equal(readState(repo, ids[0]).reason, "awaiting approval: spec");
  approve(repo, ids[0]);
  assert.equal(readState(repo, ids[0]).status, "queued");
  assert.deepEqual((await runQueue(repo)).done, [ids[0]]);
  assert.throws(() => approve(repo, ids[0]), (e) => e.code === "not_waiting");
});

test("unblock requeues a blocked task and resets its fix rounds", async () => {
  const { repo, ids } = setup();
  updateState(repo, ids[0], { status: "blocked", reason: "fix rounds exhausted", fixRounds: 2, stage: "fix" });
  unblock(repo, ids[0]);
  const st = readState(repo, ids[0]);
  assert.equal(st.status, "queued");
  assert.equal(st.fixRounds, 0);
  assert.equal(st.reason, null);
  assert.throws(() => unblock(repo, ids[0]), (e) => e.code === "not_blocked");
});

test("statusText lists each task with its stage, cost and the reason when blocked", async () => {
  const { repo, ids } = setup({ tasks: 2, over: { analyse: [{ structured_output: analysis }, needsInfo] } });
  await runQueue(repo);
  const text = statusText(repo);
  assert.match(text, new RegExp(ids[0]));
  assert.match(text, /done/);
  assert.match(text, /blocked/);
  assert.match(text, /Which one\?/);
  assert.match(text, /\$0\.05/);
  assert.match(statusText(repo, ids[1]), /Which one\?/);
  for (let i = 0; i < 3; i++) recordFailure(repo);
  assert.match(statusText(repo), /circuit breaker/);
});

test("logText prints a task's stage logs", async () => {
  const { repo, ids } = setup();
  await runQueue(repo);
  assert.match(logText(repo, ids[0]), /"event":"agent"/);
});

test("an interrupted run resumes: the killed task is picked up again and finished stages are not redone", async () => {
  const hang = { actions: [{ hang: true }] };
  const { repo, stub, ids } = setup({ over: { build: hang } });
  const code = `import(${JSON.stringify(RUN_URL)}).then(({ runQueue }) => runQueue(${JSON.stringify(repo)}))`;
  const child = spawn(process.execPath, ["-e", code], { stdio: "ignore" });
  const exited = new Promise((res) => child.on("exit", res));
  const deadline = Date.now() + 20_000;
  while (stub.calls("build") < 1 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
  assert.equal(stub.calls("build"), 1, "the build agent should have started");
  child.kill("SIGKILL");
  await exited;
  assert.equal(readState(repo, ids[0]).status, "running");
  assert.equal(existsSync(join(repo, ".factory/run.lock")), true); // left behind by the dead process

  writeFileSync(process.env.STUB_SCRIPT, JSON.stringify(script()));
  const r = await runQueue(repo);
  assert.deepEqual(r.done, [ids[0]]);
  assert.equal(stub.calls("analyse"), 1);
  assert.equal(stub.calls("spec"), 1);
});

test("the user working on their own branch during a run is a warning; the finished task stays done", async () => {
  const { repo, ids } = setup();
  const userCommit = ["git", "-C", repo, "-c", "user.name=u", "-c", "user.email=u@e.com", "commit", "--allow-empty", "-q", "-m", "user work"];
  writeFileSync(process.env.STUB_SCRIPT, JSON.stringify(script({ analyse: { structured_output: analysis, actions: [{ sh: userCommit }] } })));
  const r = await runQueue(repo);
  assert.deepEqual(r.done, [ids[0]]);
  assert.equal(readState(repo, ids[0]).status, "done");
  assert.match(r.warnings.join("\n"), /head/);
});

// ---- the PR step through the queue ----------------------------------------------------------

function shipSetup({ ship = {}, gh = {} } = {}) {
  const { repo, stub, ids } = setup();
  const bare = addBareRemote(repo);
  Object.assign(stub.config.ship, { enabled: true, base: "main" }, ship);
  const ghStub = useGh(stub.config, gh);
  writeFileSync(join(repo, ".factory/factory.json"), JSON.stringify(stub.config));
  return { repo, stub, ids, bare, ghStub };
}

test("a shipped task shows its PR in status and in the run notes", async () => {
  const { repo, ids } = shipSetup();
  const r = await runQueue(repo);
  assert.deepEqual(r.done, [ids[0]]);
  assert.match(r.notes.join("\n"), /pull\/7/);
  assert.match(r.notes.join("\n"), /stub-user/);
  assert.match(statusText(repo), /https:\/\/github\.com\/acme\/widgets\/pull\/7/);
  assert.match(statusText(repo, ids[0]), /pull\/7/);
});

test("reship opens the PR for a task that finished while ship was off", async () => {
  const { repo, stub, ids, bare } = shipSetup({ ship: { enabled: false } });
  await runQueue(repo);
  assert.equal(readState(repo, ids[0]).prUrl, null);
  stub.config.ship.enabled = true;
  writeFileSync(join(repo, ".factory/factory.json"), JSON.stringify(stub.config));
  const r = await reship(repo, ids[0]);
  assert.deepEqual(r.done, [ids[0]]);
  assert.equal(readState(repo, ids[0]).prUrl, "https://github.com/acme/widgets/pull/7");
  assert.deepEqual(g(bare, "for-each-ref", "--format=%(refname)", "refs/heads").split("\n"), [`refs/heads/${ids[0]}`.replace("refs/heads/", "refs/heads/factory/")]);
  await assert.rejects(reship(repo, ids[0]), (e) => e.code === "already_shipped");
});

test("reship refuses when ship is off, and for tasks that are not finished", async () => {
  const { repo, ids } = shipSetup({ ship: { enabled: false } });
  await assert.rejects(reship(repo, ids[0]), (e) => e.code === "ship_disabled");
  const on = shipSetup();
  await assert.rejects(reship(on.repo, on.ids[0]), (e) => e.code === "not_shippable"); // still queued
});

test("a task blocked at ship can be retried with unblock once the cause is fixed", async () => {
  const { repo, ids, ghStub } = shipSetup({ gh: { auth: "fail" } });
  const first = await runQueue(repo);
  assert.deepEqual(first.blocked, [ids[0]]);
  assert.match(readState(repo, ids[0]).reason, /^ship failed: gh is not installed/);
  ghStub.env("STUB_GH_AUTH", undefined);
  unblock(repo, ids[0]);
  assert.deepEqual((await runQueue(repo)).done, [ids[0]]);
});
