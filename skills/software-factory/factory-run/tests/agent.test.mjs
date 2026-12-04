import { test } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { makeEmptyDir, useStub } from "./helpers.mjs";
import { SCHEMAS } from "../scripts/lib/schemas.mjs";
import { stageTools, buildClaudeArgs, parseAgentResult, runAgent } from "../scripts/lib/agent.mjs";
import { agentEnv } from "../scripts/lib/env.mjs";

const REPO = "/work/my repo";
const goodAnalysis = { verdict: "ready", risk: "low", size: "small", assumptions: [], questions: [] };
const flag = (args, name) => args[args.indexOf(name) + 1];

test("every stage denies pushing, remotes, web tools and the .factory folder", () => {
  for (const stage of ["analyse", "spec", "build", "verify", "review"]) {
    const { disallowed } = stageTools(stage, REPO);
    for (const rule of ["Bash(git push *)", "Bash(git remote *)", "WebFetch", "WebSearch", `Read(/${REPO}/.factory/**)`]) {
      assert.ok(disallowed.includes(rule), `${stage} should deny ${rule}`);
    }
  }
});

test("only the build stage can edit; read-only stages do not even have Edit or Write", () => {
  for (const stage of ["analyse", "spec", "verify", "review"]) {
    const { tools, allowed } = stageTools(stage, REPO);
    for (const t of ["Edit", "Write"]) {
      assert.equal(tools.includes(t), false, `${stage} tools`);
      assert.equal(allowed.includes(t), false, `${stage} allowed`);
    }
  }
  const build = stageTools("build", REPO);
  assert.ok(build.tools.includes("Edit") && build.tools.includes("Write"));
  assert.ok(build.allowed.includes("Edit") && build.allowed.includes("Write"));
});

test("declared commands are allowed exactly and with arguments", () => {
  const { allowed } = stageTools("build", REPO, ["npm test"]);
  assert.ok(allowed.includes("Bash(npm test)"));
  assert.ok(allowed.includes("Bash(npm test *)"));
});

test("buildClaudeArgs includes the documented flags and never the unsafe ones", () => {
  const { tools, allowed, disallowed } = stageTools("build", REPO);
  const args = buildClaudeArgs({
    stage: "build",
    schema: SCHEMAS.buildResult,
    systemPrompt: "You are the builder.",
    model: "sonnet",
    budgetUsd: 2,
    tools,
    allowed,
    disallowed,
  });
  assert.ok(args.includes("-p"));
  assert.equal(flag(args, "--output-format"), "json");
  assert.deepEqual(JSON.parse(flag(args, "--json-schema")), SCHEMAS.buildResult);
  assert.equal(flag(args, "--max-budget-usd"), "2");
  assert.equal(flag(args, "--model"), "sonnet");
  assert.equal(flag(args, "--permission-mode"), "acceptEdits");
  assert.equal(flag(args, "--append-system-prompt"), "You are the builder.");
  assert.match(flag(args, "--allowedTools"), /Edit/);
  assert.match(flag(args, "--disallowedTools"), /git push/);
  for (const f of ["--no-session-persistence", "--disable-slash-commands", "--strict-mcp-config"]) assert.ok(args.includes(f), f);
  assert.equal(args.includes("--bare"), false);
  assert.equal(args.join(" ").includes("bypassPermissions"), false);
});

test("parseAgentResult returns the structured output, cost and session id", () => {
  const stdout = JSON.stringify({ result: "x", structured_output: goodAnalysis, total_cost_usd: 0.42, session_id: "s1" });
  assert.deepEqual(parseAgentResult(stdout, 0, SCHEMAS.analysis), { output: goodAnalysis, costUsd: 0.42, sessionId: "s1" });
});

test("parseAgentResult accepts a result inside an array and reports an unknown cost as null", () => {
  const stdout = JSON.stringify([{ type: "system" }, { type: "result", structured_output: goodAnalysis }]);
  const r = parseAgentResult(stdout, 0, SCHEMAS.analysis);
  assert.deepEqual(r.output, goodAnalysis);
  assert.equal(r.costUsd, null);
});

test("parseAgentResult fails loudly: non-zero exit, non-JSON, missing or invalid structured output", () => {
  const code = (fn) => {
    try {
      fn();
    } catch (e) {
      return e.code;
    }
    return "no error";
  };
  assert.equal(code(() => parseAgentResult("{}", 1, SCHEMAS.analysis)), "agent_failed");
  assert.equal(code(() => parseAgentResult("not json", 0, SCHEMAS.analysis)), "agent_invalid_output");
  assert.equal(code(() => parseAgentResult('{"result":"I refuse"}', 0, SCHEMAS.analysis)), "agent_invalid_output");
  assert.equal(code(() => parseAgentResult('{"structured_output":{}}', 0, SCHEMAS.analysis)), "agent_invalid_output");
  assert.equal(code(() => parseAgentResult('{"structured_output":{"verdict":"maybe"}}', 0, SCHEMAS.analysis)), "agent_invalid_output");
  assert.equal(code(() => parseAgentResult(JSON.stringify({ is_error: true, structured_output: goodAnalysis }), 0, SCHEMAS.analysis)), "agent_failed");
});

test("runAgent with a stub command passes the request on stdin and returns the output and cost", async () => {
  const stub = useStub({ analyse: { structured_output: goodAnalysis, cost: 0.25 } });
  const cwd = makeEmptyDir();
  const r = await runAgent({
    stage: "analyse",
    prompt: "task text with \"quotes\" and $(danger)",
    systemPrompt: "sys",
    schema: SCHEMAS.analysis,
    cwd,
    config: stub.config,
    repo: REPO,
    budgetUsd: 2,
  });
  assert.deepEqual(r.output, goodAnalysis);
  assert.equal(r.costUsd, 0.25);
  const [req] = stub.requests();
  assert.equal(req.prompt, "task text with \"quotes\" and $(danger)");
  assert.equal(req.cwd, cwd);
  assert.ok(req.disallowedTools.includes("WebFetch"));
});

test("runAgent charges the full call budget when the agent reports no cost", async () => {
  const stub = useStub({ analyse: { structured_output: goodAnalysis, cost: null } });
  const r = await runAgent({ stage: "analyse", prompt: "p", schema: SCHEMAS.analysis, cwd: makeEmptyDir(), config: stub.config, repo: REPO, budgetUsd: 1.5 });
  assert.equal(r.costUsd, 1.5);
});

test("runAgent retries once on invalid output, then throws with the cost of both attempts", async () => {
  const stub = useStub({ analyse: { structured_output: "omit", cost: 0.3 } });
  await assert.rejects(
    runAgent({ stage: "analyse", prompt: "p", schema: SCHEMAS.analysis, cwd: makeEmptyDir(), config: stub.config, repo: REPO, budgetUsd: 2 }),
    (e) => e.code === "agent_invalid_output" && Math.abs(e.costUsd - 0.6) < 1e-9,
  );
  assert.equal(stub.calls("analyse"), 2);
});

test("runAgent succeeds when the retry returns valid output", async () => {
  const stub = useStub({ analyse: [{ structured_output: "omit", cost: 0.1 }, { structured_output: goodAnalysis, cost: 0.2 }] });
  const r = await runAgent({ stage: "analyse", prompt: "p", schema: SCHEMAS.analysis, cwd: makeEmptyDir(), config: stub.config, repo: REPO, budgetUsd: 2 });
  assert.deepEqual(r.output, goodAnalysis);
  assert.ok(Math.abs(r.costUsd - 0.3) < 1e-9);
});

test("runAgent fails at once, without a retry, on a non-zero exit", async () => {
  const stub = useStub({ analyse: { actions: [{ exit: 3 }] } });
  await assert.rejects(
    runAgent({ stage: "analyse", prompt: "p", schema: SCHEMAS.analysis, cwd: makeEmptyDir(), config: stub.config, repo: REPO, budgetUsd: 2 }),
    (e) => e.code === "agent_failed",
  );
  assert.equal(stub.calls("analyse"), 1);
});

test("runAgent kills a hung agent at the stage timeout", async () => {
  const stub = useStub({ analyse: { actions: [{ hang: true }] } });
  stub.config.limits.stageMinutes = 0.01; // 0.6 seconds
  await assert.rejects(
    runAgent({ stage: "analyse", prompt: "p", schema: SCHEMAS.analysis, cwd: makeEmptyDir(), config: stub.config, repo: REPO, budgetUsd: 2 }),
    (e) => e.code === "agent_failed" && /timeout/.test(e.message),
  );
  assert.equal(stub.calls("analyse"), 1);
});

test("runAgent reports a missing command clearly", async () => {
  const stub = useStub({});
  stub.config.agent.command = "/no/such/agent-binary";
  await assert.rejects(
    runAgent({ stage: "analyse", prompt: "p", schema: SCHEMAS.analysis, cwd: makeEmptyDir(), config: stub.config, repo: REPO, budgetUsd: 2 }),
    (e) => e.code === "agent_failed" && /cannot start/.test(e.message),
  );
});

// ---- review fixes ---------------------------------------------------------------------------

test("a timed-out call is charged its full budget", async () => {
  const stub = useStub({ analyse: { actions: [{ hang: true }] } });
  stub.config.limits.stageMinutes = 0.01;
  await assert.rejects(
    runAgent({ stage: "analyse", prompt: "p", schema: SCHEMAS.analysis, cwd: makeEmptyDir(), config: stub.config, repo: REPO, budgetUsd: 2 }),
    (e) => e.code === "agent_failed" && e.costUsd === 2,
  );
});

test("the retry gets only the budget the first attempt left", async () => {
  const stub = useStub({ analyse: [{ structured_output: "omit", cost: 0.3 }, { structured_output: goodAnalysis, cost: 0.2 }] });
  await runAgent({ stage: "analyse", prompt: "p", schema: SCHEMAS.analysis, cwd: makeEmptyDir(), config: stub.config, repo: REPO, budgetUsd: 2 });
  const [first, second] = stub.requests();
  assert.equal(first.budgetUsd, 2);
  assert.ok(Math.abs(second.budgetUsd - 1.7) < 1e-9, `retry budget ${second.budgetUsd}`);
});

test("no retry happens when the first attempt used the whole budget", async () => {
  const stub = useStub({ analyse: { structured_output: "omit", cost: null } }); // unknown cost is charged in full
  await assert.rejects(
    runAgent({ stage: "analyse", prompt: "p", schema: SCHEMAS.analysis, cwd: makeEmptyDir(), config: stub.config, repo: REPO, budgetUsd: 2 }),
    (e) => e.code === "agent_invalid_output" && e.costUsd === 2,
  );
  assert.equal(stub.calls("analyse"), 1);
});

test("the build stage cannot cat files; it has the Read tool for that", () => {
  assert.equal(stageTools("build", REPO).allowed.includes("Bash(cat *)"), false);
  assert.equal(stageTools("verify", REPO).allowed.includes("Bash(cat *)"), false);
});

test("agent.command may be an array, so a path with spaces works", async () => {
  const stub = useStub({ analyse: { structured_output: goodAnalysis } });
  const dir = join(makeEmptyDir(), "with space");
  mkdirSync(dir);
  const stubCopy = join(dir, "stub-agent.mjs");
  copyFileSync(fileURLToPath(new URL("./stub-agent.mjs", import.meta.url)), stubCopy);
  stub.config.agent.command = [process.execPath, stubCopy];
  const r = await runAgent({ stage: "analyse", prompt: "p", schema: SCHEMAS.analysis, cwd: makeEmptyDir(), config: stub.config, repo: REPO, budgetUsd: 2 });
  assert.deepEqual(r.output, goodAnalysis);
});

// ---- the real claude call must run as itself, not as part of whatever session started the factory ----

test("buildClaudeArgs loads only project and local settings, so personal hooks never run in an unattended agent", () => {
  const { tools, allowed, disallowed } = stageTools("build", REPO);
  const args = buildClaudeArgs({ schema: SCHEMAS.buildResult, systemPrompt: "s", model: "sonnet", budgetUsd: 1, tools, allowed, disallowed });
  assert.equal(flag(args, "--setting-sources"), "project,local");
});

test("agentEnv drops the markers of the Claude session that launched the factory but keeps login and provider settings", () => {
  const host = {
    PATH: "/usr/bin",
    HOME: "/Users/x",
    CLAUDECODE: "1",
    CLAUDE_AGENT_SDK_VERSION: "9",
    CLAUDE_CODE_ENTRYPOINT: "desktop",
    CLAUDE_CODE_CHILD_SESSION: "1",
    CLAUDE_CODE_MESSAGING_SOCKET: "/tmp/sock",
    CLAUDE_CODE_HOST_SESSION_ID: "abc",
    CLAUDE_CODE_OAUTH_TOKEN: "keep-me",
    CLAUDE_CODE_USE_VERTEX: "1",
    CLAUDE_CONFIG_DIR: "/custom",
    ANTHROPIC_BASE_URL: "https://api.anthropic.com",
    NODE_TEST_CONTEXT: "child-v8",
  };
  const env = agentEnv(host);
  for (const gone of ["CLAUDECODE", "CLAUDE_AGENT_SDK_VERSION", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_CHILD_SESSION", "CLAUDE_CODE_MESSAGING_SOCKET", "CLAUDE_CODE_HOST_SESSION_ID", "NODE_TEST_CONTEXT"]) {
    assert.equal(gone in env, false, `${gone} should be dropped`);
  }
  for (const kept of ["PATH", "HOME", "CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CONFIG_DIR", "ANTHROPIC_BASE_URL"]) {
    assert.equal(kept in env, true, `${kept} should be kept`);
  }
  assert.ok("CLAUDECODE" in host, "the input must not be modified");
});
