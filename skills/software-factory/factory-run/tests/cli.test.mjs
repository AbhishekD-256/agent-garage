import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { spawnSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { makeRepo, makeEmptyDir, useStub, useGh, addBareRemote, git as g } from "./helpers.mjs";
import { OLD_TEST, script } from "./fixtures.mjs";

const CLI = fileURLToPath(new URL("../scripts/factory.mjs", import.meta.url));
const factory = (cwd, ...args) => {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: "utf8" });
  return { code: r.status, out: r.stdout, err: r.stderr };
};

function ready() {
  const repo = makeRepo({ "README.md": "x\n", "tests/old.test.mjs": OLD_TEST });
  assert.equal(factory(repo, "init").code, 0);
  const stub = useStub(script());
  stub.config.verify.test = "node --test";
  writeFileSync(join(repo, ".factory/factory.json"), JSON.stringify(stub.config));
  return { repo, stub };
}

test("no command, or an unknown one, exits 2 with usage", () => {
  const dir = makeEmptyDir();
  const none = factory(dir);
  assert.equal(none.code, 2);
  assert.match(none.err, /usage/i);
  assert.equal(factory(dir, "frobnicate").code, 2);
  assert.equal(factory(dir, "add").code, 2); // nothing to add
});

test("init works in an empty folder and says what it created", () => {
  const dir = makeEmptyDir();
  const r = factory(dir, "init");
  assert.equal(r.code, 0);
  assert.match(r.out, /factory\.json/);
});

test("add before init exits 1 and says to run init", () => {
  const r = factory(makeRepo(), "add", "something");
  assert.equal(r.code, 1);
  assert.match(r.err, /init/);
});

test("add stores awkward text intact, whether as one argument or several", () => {
  const { repo } = ready();
  const awkward = `He said "hi"\n$(touch pwned) \`ls\` ; && é 🚀 'q'`;
  assert.equal(factory(repo, "add", awkward).code, 0);
  assert.equal(readFileSync(join(repo, ".factory/tasks/001-he-said-hi-touch-pwned/task.md"), "utf8"), awkward);
  assert.equal(factory(repo, "add", "plain", "words", "here").code, 0);
  assert.match(readFileSync(join(repo, ".factory/tasks/002-plain-words-here/task.md"), "utf8"), /^plain words here$/);
});

test("add -f reads a spec file and marks the task as a spec", () => {
  const { repo } = ready();
  const spec = join(makeEmptyDir(), "spec.md");
  writeFileSync(spec, "# My spec\nR1: do it\n");
  assert.equal(factory(repo, "add", "-f", spec).code, 0);
  const dir = join(repo, ".factory/tasks/001-my-spec-r1-do-it");
  assert.equal(JSON.parse(readFileSync(join(dir, "state.json"), "utf8")).kind, "spec");
  assert.equal(factory(repo, "add", "-f", "/no/such/file.md").code, 1);
});

test("run on a dirty tree exits 1 and names the problem", () => {
  const { repo } = ready();
  factory(repo, "add", "a task");
  writeFileSync(join(repo, "wip.txt"), "x");
  const r = factory(repo, "run");
  assert.equal(r.code, 1);
  assert.match(r.err, /uncommitted/);
});

test("init, add, run and status work end to end through the CLI", () => {
  const { repo } = ready();
  assert.equal(factory(repo, "add", "Add a greet function").code, 0);
  const run = factory(repo, "run");
  assert.equal(run.code, 0, run.err);
  assert.match(run.out, /done/);
  assert.match(g(repo, "show", "factory/integration:greet.mjs"), /hi/);
  const status = factory(repo, "status");
  assert.equal(status.code, 0);
  assert.match(status.out, /001-add-a-greet-function/);
  assert.match(status.out, /done/);
  assert.equal(factory(repo, "log", "001-add-a-greet-function").code, 0);
});

test("unblock and approve need an id; unknown ids exit 1", () => {
  const { repo } = ready();
  assert.equal(factory(repo, "unblock").code, 2);
  assert.equal(factory(repo, "approve").code, 2);
  assert.equal(factory(repo, "unblock", "999-nope").code, 1);
  assert.equal(factory(repo, "unblock", "--breaker").code, 0);
});

test("Ctrl-C stops the agent too and releases the lock", async () => {
  const { repo } = ready();
  const hang = { ...script(), build: { actions: [{ hang: true }] } };
  writeFileSync(process.env.STUB_SCRIPT, JSON.stringify(hang));
  const pidFile = join(makeEmptyDir(), "agent.pid");
  process.env.STUB_PIDFILE = pidFile;
  factory(repo, "add", "something");
  const child = spawn(process.execPath, [CLI, "run"], { cwd: repo, stdio: "ignore" });
  const exited = new Promise((res) => child.on("exit", (code, signal) => res({ code, signal })));
  const deadline = Date.now() + 20_000;
  while (!existsSync(pidFile) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
  assert.ok(existsSync(pidFile), "the agent should be running");
  const agentPid = parseInt(readFileSync(pidFile, "utf8"), 10);
  child.kill("SIGINT");
  const { code } = await exited;
  assert.equal(code, 130);
  await new Promise((r) => setTimeout(r, 300));
  assert.throws(() => process.kill(agentPid, 0), (e) => e.code === "ESRCH", "the agent should be gone");
  assert.equal(existsSync(join(repo, ".factory/run.lock")), false);
  delete process.env.STUB_PIDFILE;
});

test("ship needs a task id; an unknown id exits 1; and shipping twice is refused", () => {
  const { repo } = ready();
  assert.equal(factory(repo, "ship").code, 2);
  assert.equal(factory(repo, "ship", "999-nope").code, 1);
});

test("run opens a draft PR when ship is on, and says which account and repository it used", () => {
  const { repo, stub } = ready();
  addBareRemote(repo);
  Object.assign(stub.config.ship, { enabled: true, base: "main" });
  useGh(stub.config);
  writeFileSync(join(repo, ".factory/factory.json"), JSON.stringify(stub.config));
  assert.equal(factory(repo, "add", "Add a greet function").code, 0);
  const run = factory(repo, "run");
  assert.equal(run.code, 0, run.err);
  assert.match(run.out, /pull\/7/);
  assert.match(run.out, /stub-user/);
  assert.match(factory(repo, "status").out, /pull\/7/);
  const again = factory(repo, "ship", "001-add-a-greet-function");
  assert.equal(again.code, 1);
  assert.match(again.err, /already has a PR/);
});
