import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeRepo, useStub, git as g, run } from "./helpers.mjs";
import { initProject } from "../scripts/lib/config.mjs";
import { addTask, readState, updateState, listTasks } from "../scripts/lib/state.mjs";
import { Ledger } from "../scripts/lib/checks.mjs";
import { addWorktree, commitAll, mergeIntoIntegration, worktreePath } from "../scripts/lib/git.mjs";
import { runTask } from "../scripts/lib/stages.mjs";
import { TEST_HEADER, OLD_TEST, BAD_TEST, analysis, specResult, plan, buildOk, scenario, verifyWith, script } from "./fixtures.mjs";

function setup({ files = { "README.md": "readme\n", "tests/old.test.mjs": OLD_TEST }, over = {}, tweak } = {}) {
  const repo = makeRepo(files);
  initProject(repo);
  const stub = useStub(script(over));
  stub.config.verify.test = "node --test";
  tweak?.(stub.config);
  const id = addTask(repo, { text: "Add a greet function" }).id;
  const ctx = { repo, id, config: stub.config, ledger: new Ledger(stub.config.limits) };
  return { repo, stub, ctx, id };
}

test("happy path: a task goes from words to merged commits on the integration branch", async () => {
  const { repo, stub, ctx, id } = setup();
  const head = g(repo, "rev-parse", "HEAD");
  assert.equal(await runTask(ctx), "done");
  const st = readState(repo, id);
  assert.equal(st.status, "done");
  assert.ok(Math.abs(st.costUsd - 0.05) < 1e-9, `cost ${st.costUsd}`);
  assert.match(g(repo, "show", "factory/integration:greet.mjs"), /hi/);
  assert.equal(g(repo, "rev-parse", "HEAD"), head);
  assert.equal(g(repo, "branch", "--show-current"), "main");
  assert.equal(g(repo, "status", "--porcelain"), "");
  assert.equal(existsSync(join(repo, ".factory/done", id, "spec.md")), true);
  assert.equal(existsSync(worktreePath(repo, id)), false);
  for (const stage of ["analyse", "spec", "build", "verify", "review"]) assert.equal(stub.calls(stage), 1, stage);
});

test("holdout text reaches only the verifier prompt", async () => {
  const { stub, ctx } = setup();
  await runTask(ctx);
  for (const r of stub.requests()) {
    const text = `${r.prompt}\n${r.systemPrompt}`;
    if (r.stage === "verify") assert.match(text, /HOLDOUT-SECRET-ALPHA/);
    else assert.doesNotMatch(text, /HOLDOUT-SECRET/, `stage ${r.stage} saw holdout text`);
  }
});

test("analyse needs-info parks the task with the questions as the reason", async () => {
  const { repo, stub, ctx, id } = setup({
    over: { analyse: { structured_output: { ...analysis, verdict: "needs-info", questions: ["Which language?"] } } },
  });
  assert.equal(await runTask(ctx), "blocked");
  const st = readState(repo, id);
  assert.equal(st.status, "blocked");
  assert.match(st.reason, /Which language\?/);
  assert.equal(stub.calls("spec"), 0);
});

test("split queues chained child tasks and finishes the parent", async () => {
  const { repo, stub, ctx, id } = setup({
    over: { analyse: { structured_output: { ...analysis, verdict: "split", parts: ["part one", "part two", "part three"] } } },
  });
  assert.equal(await runTask(ctx), "done");
  const parent = readState(repo, id);
  assert.equal(parent.status, "done");
  assert.match(parent.reason, /split into/);
  const kids = listTasks(repo).filter((t) => t.id !== id);
  assert.equal(kids.length, 3);
  assert.deepEqual(kids[0].dependsOn, []);
  assert.deepEqual(kids[1].dependsOn, [kids[0].id]);
  assert.deepEqual(kids[2].dependsOn, [kids[1].id]);
  assert.equal(kids[0].status, "queued");
  assert.equal(stub.calls("spec"), 0);
  assert.equal(existsSync(worktreePath(repo, id)), false);
});

test("a split verdict without parts is blocked, not silently dropped", async () => {
  const { repo, ctx, id } = setup({ over: { analyse: { structured_output: { ...analysis, verdict: "split" } } } });
  assert.equal(await runTask(ctx), "blocked");
  assert.match(readState(repo, id).reason, /split/);
});

test("no test command anywhere blocks the task; a plan that proposes one lets it proceed", async () => {
  const none = setup({ tweak: (c) => (c.verify.test = null) });
  assert.equal(await runTask(none.ctx), "blocked");
  assert.match(readState(none.repo, none.id).reason, /test command/);

  const proposed = setup({
    tweak: (c) => (c.verify.test = null),
    over: { spec: { structured_output: { ...specResult, plan: { ...plan, verifyCommands: { test: "node --test" } } } } },
  });
  assert.equal(await runTask(proposed.ctx), "done");
});

test("a red baseline blocks before any agent is called", async () => {
  const { repo, stub, ctx, id } = setup({ files: { "README.md": "x\n", "tests/bad.test.mjs": BAD_TEST } });
  assert.equal(await runTask(ctx), "blocked");
  assert.match(readState(repo, id).reason, /^baseline red/);
  for (const stage of ["analyse", "spec", "build", "verify", "review"]) assert.equal(stub.calls(stage), 0, stage);
});

test("verify.setup runs in the worktree before the verify commands", async () => {
  const { ctx } = setup({
    tweak: (c) => {
      c.verify.setup = `node -e "require('node:fs').writeFileSync('marker.txt','1')"`;
      c.verify.test = `node -e "require('node:fs').accessSync('marker.txt')" && node --test`;
    },
  });
  assert.equal(await runTask(ctx), "done");
});

test("a spec that fails the spec check twice blocks the task", async () => {
  const { repo, stub, ctx, id } = setup({
    over: { spec: { structured_output: { ...specResult, plan: { ...plan, holdoutCount: 2 } } } },
  });
  assert.equal(await runTask(ctx), "blocked");
  assert.match(readState(repo, id).reason, /spec check failed/);
  assert.equal(stub.calls("spec"), 2);
  assert.match(stub.requests().filter((r) => r.stage === "spec")[1].prompt, /holdoutCount/);
});

test("bad JSON from a stage fails loudly: blocked with the error code, never done", async () => {
  const { repo, stub, ctx, id } = setup({ over: { analyse: { structured_output: "omit" } } });
  assert.equal(await runTask(ctx), "blocked");
  assert.match(readState(repo, id).reason, /^agent_invalid_output/);
  assert.equal(stub.calls("analyse"), 2);
});

test("a verify pass without a command or evidence is treated as a fail, then fixed", async () => {
  const { repo, stub, ctx, id } = setup({
    over: { verify: [verifyWith({ S1: { evidence: "" } }), verifyWith()], build: [buildOk, { ...buildOk, actions: [] }] },
  });
  assert.equal(await runTask(ctx), "done");
  assert.equal(readState(repo, id).fixRounds, 1);
  assert.equal(stub.calls("verify"), 2);
  assert.equal(stub.calls("build"), 2);
});

test("a verifier that skips a scenario id is treated as a fail", async () => {
  const short = { structured_output: { scenarios: [scenario("S1", "public")] } };
  const { repo, ctx, id } = setup({ over: { verify: short } });
  assert.equal(await runTask(ctx), "blocked");
  assert.match(readState(repo, id).reason, /fix rounds/);
});

test("never-passing verify ends blocked after exactly maxFixRounds fix rounds, and the fix prompt hides the holdout", async () => {
  const failing = verifyWith({ H1: { status: "fail", observed: "returned undefined" } });
  const { repo, stub, ctx, id } = setup({ over: { verify: failing } });
  const before = g(repo, "rev-parse", "factory/integration");
  assert.equal(await runTask(ctx), "blocked");
  const st = readState(repo, id);
  assert.equal(st.fixRounds, 2);
  assert.match(st.reason, /fix rounds/);
  assert.equal(stub.calls("build"), 3); // one package + two fix rounds
  assert.equal(g(repo, "rev-parse", "factory/integration"), before);
  const fixes = stub.requests().filter((r) => r.stage === "build").slice(1);
  for (const f of fixes) {
    assert.match(f.prompt, /R1/);
    assert.match(f.prompt, /returned undefined/);
    assert.doesNotMatch(f.prompt, /HOLDOUT-SECRET/);
  }
});

test("deleting an existing test is caught by the tamper check and never merges", async () => {
  const tamper = { ...buildOk, actions: [{ delete: "tests/old.test.mjs" }, ...buildOk.actions] };
  const { repo, stub, ctx, id } = setup({ over: { build: tamper } });
  const before = g(repo, "rev-parse", "factory/integration");
  assert.equal(await runTask(ctx), "blocked");
  assert.match(readState(repo, id).reason, /fix rounds/);
  assert.equal(g(repo, "rev-parse", "factory/integration"), before);
  assert.equal(stub.calls("review"), 0); // the script's own check caught it; no agent needed
  assert.match(stub.requests().filter((r) => r.stage === "build")[1].prompt, /test file deleted: tests\/old\.test\.mjs/);
});

test("a test deletion the spec lists in testChanges is allowed", async () => {
  const tamper = { ...buildOk, actions: [{ delete: "tests/old.test.mjs" }, ...buildOk.actions] };
  const listed = { ...specResult, plan: { ...plan, testChanges: ["tests/old.test.mjs"] } };
  const { ctx } = setup({ over: { build: tamper, spec: { structured_output: listed } } });
  assert.equal(await runTask(ctx), "done");
});

test("reviewer blockers go to a fix round and then the task completes", async () => {
  const blocker = { structured_output: { findings: [{ severity: "blocker", file: "greet.mjs", claim: "no null check", fix: "guard it" }] } };
  const { stub, ctx } = setup({ over: { review: [blocker, { structured_output: { findings: [] } }], build: [buildOk, { ...buildOk, actions: [] }] } });
  assert.equal(await runTask(ctx), "done");
  assert.match(stub.requests().filter((r) => r.stage === "build")[1].prompt, /no null check/);
});

test("gates.spec stops after the spec and resumes at build once approved", async () => {
  const { repo, stub, ctx, id } = setup({ tweak: (c) => (c.gates.spec = true) });
  assert.equal(await runTask(ctx), "blocked");
  const st = readState(repo, id);
  assert.equal(st.reason, "awaiting approval: spec");
  assert.equal(st.stage, "build");
  assert.equal(existsSync(join(repo, ".factory/tasks", id, "spec.md")), true);
  updateState(repo, id, { status: "queued", reason: null, approvals: { spec: true } });
  assert.equal(await runTask(ctx), "done");
  assert.equal(stub.calls("spec"), 1); // not re-run
  assert.equal(stub.calls("analyse"), 1);
});

test("gates.merge waits before merging", async () => {
  const { repo, ctx, id } = setup({ tweak: (c) => (c.gates.merge = true) });
  const before = g(repo, "rev-parse", "factory/integration");
  assert.equal(await runTask(ctx), "blocked");
  assert.equal(readState(repo, id).reason, "awaiting approval: merge");
  assert.equal(g(repo, "rev-parse", "factory/integration"), before);
  updateState(repo, id, { status: "queued", reason: null, approvals: { merge: true } });
  assert.equal(await runTask(ctx), "done");
});

test("a merge conflict blocks the task and counts toward the circuit breaker", async () => {
  const touchReadme = { ...buildOk, actions: [{ write: { path: "README.md", content: "from the task\n" } }, ...buildOk.actions] };
  const { repo, ctx, id } = setup({ over: { build: touchReadme } });
  addWorktree(repo, id, `factory/${id}`, "factory/integration"); // pin the task's base before integration moves
  const adv = addWorktree(repo, "adv", "factory/adv", "factory/integration");
  writeFileSync(join(adv, "README.md"), "from someone else\n");
  commitAll(adv, "advance");
  assert.equal(mergeIntoIntegration(repo, "factory/adv", "factory/integration").ok, true);
  assert.equal(await runTask(ctx), "blocked");
  assert.match(readState(repo, id).reason, /merge conflict/);
  const failures = JSON.parse(readFileSync(join(repo, ".factory/breaker.json"), "utf8")).failures;
  assert.equal(failures.length, 1);
});

test("a merged result that fails verify is rolled back and blocked", async () => {
  // The task's own tests pass in its worktree but break once merged with newer integration work.
  const breaker = { ...buildOk, actions: [...buildOk.actions] };
  const { repo, ctx, id } = setup({ over: { build: breaker } });
  addWorktree(repo, id, `factory/${id}`, "factory/integration");
  const adv = addWorktree(repo, "adv", "factory/adv", "factory/integration");
  writeFileSync(join(adv, "tests/zzz.test.mjs"), `${TEST_HEADER}import { existsSync } from "node:fs";\ntest("greet must not exist yet", () => assert.equal(existsSync("greet.mjs"), false));\n`);
  commitAll(adv, "advance");
  mergeIntoIntegration(repo, "factory/adv", "factory/integration");
  const before = g(repo, "rev-parse", "factory/integration");
  assert.equal(await runTask(ctx), "blocked");
  assert.match(readState(repo, id).reason, /integration verify failed/);
  assert.equal(g(repo, "rev-parse", "factory/integration"), before);
});

test("the task budget cap blocks the task; the run budget cap stops the run and keeps the task queued", async () => {
  const task = setup({ tweak: (c) => (c.limits.taskUsd = 0.015) });
  assert.equal(await runTask(task.ctx), "blocked");
  assert.match(readState(task.repo, task.id).reason, /task budget/);

  const run = setup({ tweak: (c) => (c.limits.runUsd = 0.015) });
  await assert.rejects(runTask(run.ctx), (e) => e.code === "budget" && e.scope === "run");
  const st = readState(run.repo, run.id);
  assert.equal(st.status, "queued");
  assert.match(st.reason, /run budget/);
});

test("a crash mid-build resumes without redoing the analyse and spec stages", async () => {
  const hang = { ...buildOk, actions: [{ hang: true }] };
  const { repo, stub, ctx, id } = setup({ over: { build: hang }, tweak: (c) => (c.limits.stageMinutes = 0.02) });
  assert.equal(await runTask(ctx), "blocked"); // the build agent timed out
  assert.match(readState(repo, id).reason, /timeout/);
  // fix the "agent" and put the task back, as `factory unblock` does
  writeFileSync(process.env.STUB_SCRIPT, JSON.stringify(script()));
  updateState(repo, id, { status: "queued", reason: null });
  ctx.config.limits.stageMinutes = 20;
  assert.equal(await runTask(ctx), "done");
  assert.equal(stub.calls("analyse"), 1);
  assert.equal(stub.calls("spec"), 1);
});

// ---- review fixes ---------------------------------------------------------------------------

test("a crash between merge and verify is not reported done: the merged result is verified on resume", async () => {
  const { repo, ctx, id } = setup({ tweak: (c) => (c.gates.merge = true) });
  addWorktree(repo, id, `factory/${id}`, "factory/integration"); // pin the task's base
  const adv = addWorktree(repo, "adv", "factory/adv", "factory/integration");
  writeFileSync(join(adv, "tests/zzz.test.mjs"), `${TEST_HEADER}import { existsSync } from "node:fs";\ntest("greet must not exist yet", () => assert.equal(existsSync("greet.mjs"), false));\n`);
  commitAll(adv, "advance");
  mergeIntoIntegration(repo, "factory/adv", "factory/integration");
  assert.equal(await runTask(ctx), "blocked"); // stops at the merge gate, ready to integrate
  const before = g(repo, "rev-parse", "factory/integration");
  // What a kill after the merge but before verify finished leaves behind:
  writeFileSync(join(repo, ".factory/tasks", id, "integrate.json"), JSON.stringify({ before, verified: false }));
  assert.equal(mergeIntoIntegration(repo, `factory/${id}`, "factory/integration").ok, true);
  updateState(repo, id, { status: "queued", reason: null, approvals: { merge: true } });
  assert.equal(await runTask(ctx), "blocked");
  assert.match(readState(repo, id).reason, /integration verify failed/);
  assert.equal(g(repo, "rev-parse", "factory/integration"), before);
});

test("a merge that was not yet verified when the run died completes once it verifies on resume", async () => {
  const { repo, ctx, id } = setup({ tweak: (c) => (c.gates.merge = true) });
  assert.equal(await runTask(ctx), "blocked");
  const before = g(repo, "rev-parse", "factory/integration");
  writeFileSync(join(repo, ".factory/tasks", id, "integrate.json"), JSON.stringify({ before, verified: false }));
  mergeIntoIntegration(repo, `factory/${id}`, "factory/integration");
  updateState(repo, id, { status: "queued", reason: null, approvals: { merge: true } });
  assert.equal(await runTask(ctx), "done");
  assert.equal(JSON.parse(readFileSync(join(repo, ".factory/done", id, "integrate.json"), "utf8")).verified, true);
});

test("a greenfield task that adds no test files is blocked even though its test command exits 0", async () => {
  const noTests = { ...buildOk, actions: [buildOk.actions[0]] }; // greet.mjs only
  const proposed = { ...specResult, plan: { ...plan, verifyCommands: { test: "node --test" } } };
  const { repo, stub, ctx, id } = setup({ tweak: (c) => (c.verify.test = null), over: { build: noTests, spec: { structured_output: proposed } } });
  assert.equal(await runTask(ctx), "blocked");
  assert.match(readState(repo, id).reason, /fix rounds/);
  assert.match(stub.requests().filter((r) => r.stage === "build")[1].prompt, /no test files/);
});

test("rewriting a verify script in package.json by repeating the key is caught", async () => {
  const pkg = '{\n  "scripts": {\n    "test": "node --test",\n    "lint": "x"\n  }\n}\n';
  const sneaky = '{\n  "scripts": {\n    "test": "node --test",\n    "lint": "x",\n    "test": "true"\n  }\n}\n';
  const tamper = { ...buildOk, actions: [{ write: { path: "package.json", content: sneaky } }, ...buildOk.actions] };
  const { repo, stub, ctx, id } = setup({
    files: { "README.md": "r\n", "tests/old.test.mjs": OLD_TEST, "package.json": pkg },
    over: { build: tamper },
  });
  assert.equal(await runTask(ctx), "blocked");
  assert.match(stub.requests().filter((r) => r.stage === "build")[1].prompt, /verify script changed: package\.json/);
  assert.match(readState(repo, id).reason, /fix rounds/);
});

test("files that failing verify commands leave behind are not committed in the fix round", async () => {
  // The project's own command fails once greet.mjs exists and fixed.txt does not, and it always writes artifact.txt.
  const cmd = `node -e "const fs=require('node:fs'); fs.writeFileSync('artifact.txt','x'); process.exit(fs.existsSync('greet.mjs') && !fs.existsSync('fixed.txt') ? 1 : 0)" && node --test`;
  const fixer = { structured_output: { packageId: "fix", summary: "added fixed.txt", done: true }, actions: [{ write: { path: "fixed.txt", content: "1" } }] };
  const { repo, ctx } = setup({ tweak: (c) => (c.verify.test = cmd), over: { build: [buildOk, fixer] } });
  assert.equal(await runTask(ctx), "done");
  assert.notEqual(run(repo, "git", ["cat-file", "-e", "factory/integration:artifact.txt"]).code, 0, "artifact.txt must not be in the merged result");
  assert.equal(run(repo, "git", ["cat-file", "-e", "factory/integration:fixed.txt"]).code, 0);
});
