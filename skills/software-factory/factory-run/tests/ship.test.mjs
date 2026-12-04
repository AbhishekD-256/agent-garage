import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { makeRepo, useStub, useGh, addBareRemote, useGitSpy, git as g } from "./helpers.mjs";
import { initProject } from "../scripts/lib/config.mjs";
import { addTask, readState, updateState } from "../scripts/lib/state.mjs";
import { Ledger } from "../scripts/lib/checks.mjs";
import { runTask } from "../scripts/lib/stages.mjs";
import { OLD_TEST, buildOk, script } from "./fixtures.mjs";

const ID = "001-add-a-greet-function";
const FAKE_TOKEN = "gh" + "p_" + "b".repeat(36);

function setup({ over = {}, remote = true, ship = {}, gh = {}, files } = {}) {
  const repo = makeRepo(files ?? { "README.md": "readme\n", "tests/old.test.mjs": OLD_TEST });
  initProject(repo);
  const bare = remote ? addBareRemote(repo) : null;
  const stub = useStub(script(over));
  stub.config.verify.test = "node --test";
  Object.assign(stub.config.ship, { enabled: true, base: "main" }, ship);
  const ghStub = useGh(stub.config, gh);
  const id = addTask(repo, { text: "Add a greet function" }).id;
  const ctx = { repo, id, config: stub.config, ledger: new Ledger(stub.config.limits) };
  return { repo, bare, stub, ghStub, ctx, id };
}
const remoteHeads = (bare) => g(bare, "for-each-ref", "--format=%(refname)", "refs/heads").split("\n").filter(Boolean);
const prCreate = (ghStub) => ghStub.calls().find((a) => a[0] === "pr" && a[1] === "create");
const after = (args, flag) => args[args.indexOf(flag) + 1];

test("with ship off, nothing leaves the machine and the task is simply done", async () => {
  const { bare, ghStub, ctx, id } = setup({ ship: { enabled: false } });
  assert.equal(await runTask(ctx), "done");
  assert.deepEqual(remoteHeads(bare), []);
  assert.equal(ghStub.calls().length, 0);
  assert.equal(readState(ctx.repo, id).prUrl ?? null, null);
});

test("with ship on, one branch is pushed and one draft PR is opened", async () => {
  const { repo, bare, ghStub, ctx, id } = setup();
  const mainBefore = g(repo, "rev-parse", "main");
  assert.equal(await runTask(ctx), "done");
  assert.equal(id, ID);
  assert.deepEqual(remoteHeads(bare), [`refs/heads/factory/${ID}`]); // never main, never the integration branch
  assert.equal(g(bare, "rev-parse", `factory/${ID}`), g(repo, "rev-parse", `factory/${ID}`));
  const call = prCreate(ghStub);
  assert.ok(call.includes("--draft"));
  assert.equal(after(call, "--base"), "main");
  assert.equal(after(call, "--head"), `factory/${ID}`);
  assert.match(after(call, "--title"), /^\[factory\] Add a greet function/);
  assert.match(readFileSync(after(call, "--body-file"), "utf8"), /Evidence/);
  const st = readState(repo, id);
  assert.equal(st.status, "done");
  assert.equal(st.prUrl, "https://github.com/acme/widgets/pull/7");
  assert.equal(st.ship.account, "stub-user");
  assert.equal(g(repo, "rev-parse", "main"), mainBefore);
  assert.equal(g(repo, "status", "--porcelain"), "");
});

test("draft false opens a ready-for-review PR", async () => {
  const { ghStub, ctx } = setup({ ship: { draft: false } });
  assert.equal(await runTask(ctx), "done");
  assert.equal(prCreate(ghStub).includes("--draft"), false);
});

test("a remote owned by someone other than expectOwner blocks before anything is sent", async () => {
  const { repo, ghStub, ctx, id } = setup({ remote: false, ship: { expectOwner: "my-company" } });
  g(repo, "remote", "add", "origin", "git@github.com:someone-else/widgets.git");
  assert.equal(await runTask(ctx), "blocked");
  assert.match(readState(repo, id).reason, /^ship failed: the remote git@github\.com:someone-else\/widgets\.git belongs to "someone-else", not the expected "my-company"/);
  assert.equal(prCreate(ghStub), undefined);
});

test("no such remote blocks and keeps the work", async () => {
  const { repo, ctx, id } = setup({ remote: false });
  assert.equal(await runTask(ctx), "blocked");
  assert.match(readState(repo, id).reason, /remote "origin" does not exist/);
  assert.match(g(repo, "show", "factory/integration:greet.mjs"), /hi/);
});

test("gh signed out blocks before any push", async () => {
  const { repo, bare, ctx, id } = setup({ gh: { auth: "fail" } });
  assert.equal(await runTask(ctx), "blocked");
  assert.match(readState(repo, id).reason, /gh is not installed or not signed in/);
  assert.deepEqual(remoteHeads(bare), []);
});

test("a secret in the task's diff blocks the push, and the report never repeats it", async () => {
  const leaky = { ...buildOk, actions: [...buildOk.actions, { write: { path: "config.js", content: `export const t = "${FAKE_TOKEN}";\n` } }] };
  const { repo, bare, ghStub, ctx, id } = setup({ over: { build: leaky } });
  assert.equal(await runTask(ctx), "blocked");
  const reason = readState(repo, id).reason;
  assert.match(reason, /^ship failed: possible secret/);
  assert.match(reason, /config\.js:1/);
  assert.equal(reason.includes(FAKE_TOKEN), false);
  assert.deepEqual(remoteHeads(bare), []);
  assert.equal(prCreate(ghStub), undefined);
});

test("the secret scan can be turned off in config", async () => {
  const leaky = { ...buildOk, actions: [...buildOk.actions, { write: { path: "config.js", content: `export const t = "${FAKE_TOKEN}";\n` } }] };
  const { ctx } = setup({ over: { build: leaky }, ship: { secretScan: false } });
  assert.equal(await runTask(ctx), "done");
});

test("a task that changed nothing is not turned into an empty PR", async () => {
  const { repo, ghStub, ctx, id } = setup({ over: { build: { ...buildOk, actions: [] } } });
  assert.equal(await runTask(ctx), "blocked");
  assert.match(readState(repo, id).reason, /made no changes/);
  assert.equal(prCreate(ghStub), undefined);
});

test("a remote branch with the same name but different commits blocks", async () => {
  const { repo, bare, ctx, id } = setup();
  g(repo, "push", "-q", bare, `main:refs/heads/factory/${ID}`);
  assert.equal(await runTask(ctx), "blocked");
  assert.match(readState(repo, id).reason, /already exists on origin with different commits/);
});

test("when gh fails after the push, a retry opens the PR without pushing again", async () => {
  const { repo, bare, ghStub, ctx, id } = setup({ gh: { create: "fail" } });
  assert.equal(await runTask(ctx), "blocked");
  assert.match(readState(repo, id).reason, /gh pr create failed/);
  const pushed = g(bare, "rev-parse", `factory/${ID}`);
  ghStub.env("STUB_GH_CREATE", undefined);
  updateState(repo, id, { status: "queued", reason: null });
  assert.equal(await runTask(ctx), "done");
  assert.equal(g(bare, "rev-parse", `factory/${ID}`), pushed);
  assert.equal(readState(repo, id).prUrl, "https://github.com/acme/widgets/pull/7");
});

test("a PR that already exists for the branch is reused, not duplicated", async () => {
  const { repo, ghStub, ctx, id } = setup({ gh: { existingPr: "https://github.com/acme/widgets/pull/3" } });
  assert.equal(await runTask(ctx), "done");
  assert.equal(readState(repo, id).prUrl, "https://github.com/acme/widgets/pull/3");
  assert.equal(prCreate(ghStub), undefined);
});

test("with no ship.base, the remote's default branch is used", async () => {
  const { ghStub, ctx } = setup({ ship: { base: null }, gh: { defaultBranch: "trunk" } });
  assert.equal(await runTask(ctx), "done");
  assert.equal(after(prCreate(ghStub), "--base"), "trunk");
});

test("an unknown base branch blocks with a clear instruction", async () => {
  const { repo, ctx, id } = setup({ ship: { base: null } });
  assert.equal(await runTask(ctx), "blocked");
  assert.match(readState(repo, id).reason, /set ship\.base/);
});

test("a PR lists earlier factory tasks that are not merged yet", async () => {
  const second = { ...buildOk, structured_output: { packageId: "p1", summary: "bye", done: true }, actions: [{ write: { path: "bye.mjs", content: 'export const bye = () => "bye";\n' } }] };
  const { repo, stub, ctx, id } = setup({ ship: { enabled: false }, over: { build: [buildOk, second] } });
  assert.equal(await runTask(ctx), "done"); // first task, not shipped
  stub.config.ship.enabled = true;
  const id2 = addTask(repo, { text: "Add a bye function" }).id;
  assert.equal(await runTask({ ...ctx, id: id2 }), "done");
  assert.match(readFileSync(join(repo, ".factory/tasks", id2, "pr-body.md"), "utf8"), new RegExp(id));
  assert.equal(existsSync(join(repo, ".factory/tasks", id2, "pr-body.md")), true);
});

// ---- review fixes ---------------------------------------------------------------------------

import { verifyWith } from "./fixtures.mjs";
import { listTasks } from "../scripts/lib/state.mjs";

test("turning ship off while a task waits at ship finishes it locally and pushes nothing", async () => {
  const { repo, bare, ghStub, stub, ctx, id } = setup({ gh: { auth: "fail" } });
  assert.equal(await runTask(ctx), "blocked");
  assert.equal(readState(repo, id).stage, "ship");
  stub.config.ship.enabled = false;
  updateState(repo, id, { status: "queued", reason: null });
  assert.equal(await runTask(ctx), "done");
  assert.deepEqual(remoteHeads(bare), []);
  assert.equal(prCreate(ghStub), undefined);
  assert.equal(readState(repo, id).prUrl, null);
});

test("the owner check covers the push URL as well as the fetch URL", async () => {
  const { repo, ghStub, ctx, id } = setup({ remote: false, ship: { expectOwner: "my-company" } });
  g(repo, "remote", "add", "origin", "git@github.com:my-company/w.git");
  g(repo, "remote", "set-url", "--push", "origin", "/tmp/elsewhere/evil.git");
  assert.equal(await runTask(ctx), "blocked");
  assert.match(readState(repo, id).reason, /push URL \/tmp\/elsewhere\/evil\.git belongs to "an unknown owner"/);
  assert.equal(prCreate(ghStub), undefined);
});

test("a look-alike host does not pass the owner check", async () => {
  const { repo, ctx, id } = setup({ remote: false, ship: { expectOwner: "my-company" } });
  g(repo, "remote", "add", "origin", "https://evil.example/my-company/w.git");
  assert.equal(await runTask(ctx), "blocked");
  assert.match(readState(repo, id).reason, /host "evil\.example" is not the expected "github\.com"/);
});

test("expectAccount refuses a gh login that is not the expected one, and accepts it case-insensitively", async () => {
  const wrong = setup({ ship: { expectAccount: "someone" }, gh: { user: "stub-user" } });
  assert.equal(await runTask(wrong.ctx), "blocked");
  assert.match(readState(wrong.repo, wrong.id).reason, /gh is signed in as "stub-user", not the expected "someone"/);
  assert.deepEqual(remoteHeads(wrong.bare), []);
  const right = setup({ ship: { expectAccount: "STUB-USER" } });
  assert.equal(await runTask(right.ctx), "done");
});

test("the account and repository are announced before anything is pushed", async () => {
  const notes = [];
  const { ctx } = setup();
  assert.equal(await runTask({ ...ctx, onNote: (m) => notes.push(m) }), "done");
  assert.match(notes.join("\n"), /stub-user/);
  assert.match(notes.join("\n"), /factory\/001-add-a-greet-function/);
});

test("a secret that is only in earlier, unpushed history still blocks the push", async () => {
  const { repo, bare, ctx, id } = setup({ files: { "README.md": "r\n", "tests/old.test.mjs": OLD_TEST, "creds.js": `export const t = "${FAKE_TOKEN}";\n` } });
  assert.equal(await runTask(ctx), "blocked");
  const reason = readState(repo, id).reason;
  assert.match(reason, /^ship failed: possible secret/);
  assert.match(reason, /creds\.js:1/);
  assert.equal(reason.includes(FAKE_TOKEN), false);
  assert.deepEqual(remoteHeads(bare), []);
});

test("history the remote already has is not scanned again", async () => {
  const { repo, ctx } = setup({ files: { "README.md": "r\n", "tests/old.test.mjs": OLD_TEST, "creds.js": `export const t = "${FAKE_TOKEN}";\n` } });
  g(repo, "push", "-q", "origin", "main");
  assert.equal(await runTask(ctx), "done");
});

test("a secret added in a build commit and removed in a fix round is still caught", async () => {
  const leaky = { ...buildOk, actions: [...buildOk.actions, { write: { path: "config.js", content: `export const t = "${FAKE_TOKEN}";\n` } }] };
  const fixer = { structured_output: { packageId: "fix", summary: "removed it", done: true }, actions: [{ delete: "config.js" }] };
  const { repo, bare, ctx, id } = setup({ over: { build: [leaky, fixer], verify: [verifyWith({ S1: { status: "fail", observed: "x" } }), verifyWith()] } });
  assert.equal(await runTask(ctx), "blocked");
  assert.match(readState(repo, id).reason, /^ship failed: possible secret/);
  assert.deepEqual(remoteHeads(bare), []);
});

test("a secret in the PR description text blocks the push, and is never repeated", async () => {
  const { repo, bare, ghStub, ctx, id } = setup({ over: { verify: verifyWith({ S1: { evidence: `printed ${FAKE_TOKEN}` } }) } });
  assert.equal(await runTask(ctx), "blocked");
  const reason = readState(repo, id).reason;
  assert.match(reason, /possible secret.*PR description/);
  assert.equal(reason.includes(FAKE_TOKEN), false);
  assert.deepEqual(remoteHeads(bare), []);
  assert.equal(prCreate(ghStub), undefined);
});

test("credentials in a remote URL never reach the reason, the state or the logs", async () => {
  const pw = "s3cr3t-pass-word";
  const { repo, ctx, id } = setup({ remote: false, ship: { expectHost: "127.0.0.1" } });
  g(repo, "remote", "add", "origin", `https://deploy:${pw}@127.0.0.1:9/acme/widgets.git`);
  assert.equal(await runTask(ctx), "blocked");
  const everything = [readState(repo, id).reason, readFileSync(join(repo, ".factory/tasks", id, "state.json"), "utf8"), readFileSync(join(repo, ".factory/tasks", id, "log/ship.jsonl"), "utf8")].join("\n");
  assert.match(readState(repo, id).reason, /^ship failed: cannot reach the remote/);
  assert.equal(everything.includes(pw), false);
});

test("only open PRs count as already existing, and gh is asked for them by state", async () => {
  const { ghStub, ctx } = setup();
  assert.equal(await runTask(ctx), "done");
  const list = ghStub.calls().find((a) => a[0] === "pr" && a[1] === "list");
  assert.equal(after(list, "--state"), "open");
  assert.match(after(list, "--jq"), /\/\/ empty$/);
});

test("the push is one explicit, unforced, hook-free branch push with nothing extra", async () => {
  const { repo, bare, ctx, id } = setup();
  g(repo, "config", "push.followTags", "true");
  g(repo, "tag", "-a", "-m", "private", "v-private", "main");
  const spy = useGitSpy();
  try {
    assert.equal(await runTask(ctx), "done");
    const pushes = spy.calls().filter((a) => a[0] === "push");
    assert.equal(pushes.length, 1);
    assert.deepEqual(pushes[0], ["push", "--no-verify", "--no-follow-tags", "--no-recurse-submodules", "origin", `factory/${id}:refs/heads/factory/${id}`]);
    for (const flag of ["--force", "-f", "--force-with-lease", "--mirror", "--all", "--tags", "--delete"]) assert.equal(pushes[0].includes(flag), false, flag);
  } finally {
    spy.restore();
  }
  assert.deepEqual(g(bare, "for-each-ref", "--format=%(refname)", "refs/tags").split("\n").filter(Boolean), []);
});

test("git never stops to ask for a password during an unattended run", async () => {
  const { repo, ctx } = setup({ remote: false });
  g(repo, "remote", "add", "origin", "https://deploy:pw@127.0.0.1:9/acme/widgets.git");
  ctx.config.ship.expectHost = "127.0.0.1";
  const spy = useGitSpy();
  try {
    await runTask(ctx);
  } finally {
    spy.restore();
  }
  assert.ok(spy.calls().some((a) => a[0] === "ls-remote"), "the remote was contacted");
  const settings = spy.promptSettings();
  assert.ok(settings.length > 0);
  assert.deepEqual([...new Set(settings)], ["0"], "every git call must run with GIT_TERMINAL_PROMPT=0");
});
