// The only place the factory talks to a model. One adapter builds the `claude -p` call for a stage;
// `agent.command` in the config swaps in any executable with the same inputs (tests use a stub).
import { spawn } from "node:child_process";
import { FactoryError } from "./errors.mjs";
import { cleanEnv, agentEnv } from "./env.mjs";
import { validate } from "./schemas.mjs";

const READ = ["Read", "Glob", "Grep"];
const GIT_READ = ["Bash(git status *)", "Bash(git diff *)", "Bash(git log *)", "Bash(git show *)", "Bash(git ls-files *)"];
const RUNNERS = [
  "Bash(node *)",
  "Bash(npm test*)",
  "Bash(npm run *)",
  "Bash(python *)",
  "Bash(python3 *)",
  "Bash(pytest *)",
  "Bash(cargo *)",
  "Bash(make *)",
  "Bash(ls *)",
  "Bash(mkdir *)",
];

// `tools` is what exists for the stage at all (so acceptEdits cannot let a read-only stage edit);
// `allowed` is what runs without asking. Anything else is denied in a non-interactive run.
const STAGES = {
  analyse: { tools: [...READ, "Bash"], allowed: [...READ, ...GIT_READ, "Bash(ls *)"] },
  spec: { tools: [...READ, "Bash"], allowed: [...READ, ...GIT_READ, "Bash(ls *)"] },
  build: { tools: [...READ, "Edit", "Write", "Bash"], allowed: [...READ, "Edit", "Write", ...GIT_READ, ...RUNNERS] },
  verify: { tools: [...READ, "Bash"], allowed: [...READ, ...GIT_READ, ...RUNNERS] },
  review: { tools: [...READ, "Bash"], allowed: [...READ, ...GIT_READ, "Bash(ls *)"] },
};

// These are a seatbelt, not a sandbox: prefix rules do not stop every way around them.
const DENY = [
  "WebFetch",
  "WebSearch",
  "Bash(git push *)",
  "Bash(git remote *)",
  "Bash(git config *)",
  "Bash(git checkout *)",
  "Bash(git switch *)",
  "Bash(git reset *)",
  "Bash(git clean *)",
  "Bash(git branch *)",
  "Bash(git worktree *)",
  "Bash(gh *)",
  "Bash(curl *)",
  "Bash(wget *)",
  "Bash(ssh *)",
  "Bash(scp *)",
  "Bash(npm publish*)",
  "Bash(npm login*)",
];

export function stageTools(stage, repo, extraCommands = []) {
  const base = STAGES[stage];
  if (!base) throw new FactoryError("bad_stage", `unknown stage: ${stage}`);
  const declared = extraCommands.flatMap((c) => [`Bash(${c})`, `Bash(${c} *)`]);
  // Agents get everything in their prompt; none needs to read or write the factory's own folder.
  const factoryDir = `/${repo}/.factory/**`;
  return {
    tools: [...base.tools],
    allowed: [...base.allowed, ...declared],
    disallowed: [...DENY, `Read(${factoryDir})`, `Edit(${factoryDir})`, `Write(${factoryDir})`],
  };
}

export function buildClaudeArgs({ schema, systemPrompt, model, budgetUsd, tools, allowed, disallowed }) {
  return [
    "-p",
    "--output-format",
    "json",
    "--json-schema",
    JSON.stringify(schema),
    "--max-budget-usd",
    String(budgetUsd),
    "--model",
    model,
    "--no-session-persistence",
    "--permission-mode",
    "acceptEdits",
    "--disable-slash-commands",
    "--strict-mcp-config",
    // Personal (user-level) settings and hooks must not run inside an unattended agent.
    "--setting-sources",
    "project,local",
    "--append-system-prompt",
    systemPrompt,
    "--tools",
    tools.join(","),
    "--allowedTools",
    allowed.join(","),
    "--disallowedTools",
    disallowed.join(","),
  ];
}

// Reads only the documented fields of claude's JSON (structured_output, total_cost_usd, session_id).
export function parseAgentResult(stdout, exitCode, schema) {
  if (exitCode !== 0) {
    throw new FactoryError("agent_failed", `agent exited with code ${exitCode}: ${stdout.trim().slice(0, 300)}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    throw new FactoryError("agent_invalid_output", `agent output is not JSON: ${stdout.trim().slice(0, 200)}`);
  }
  if (Array.isArray(parsed)) {
    parsed = [...parsed].reverse().find((m) => m && typeof m === "object" && (m.type === "result" || "structured_output" in m)) ?? {};
  }
  if (parsed.is_error === true) {
    throw new FactoryError("agent_failed", `agent reported an error: ${String(parsed.result ?? "").slice(0, 300)}`);
  }
  const output = parsed.structured_output;
  if (output === undefined || output === null) {
    throw new FactoryError("agent_invalid_output", "agent returned no structured_output");
  }
  const problems = validate(schema, output);
  if (problems.length > 0) {
    throw new FactoryError("agent_invalid_output", `structured_output does not match the schema: ${problems.join("; ")}`);
  }
  return {
    output,
    costUsd: typeof parsed.total_cost_usd === "number" ? parsed.total_cost_usd : null,
    sessionId: typeof parsed.session_id === "string" ? parsed.session_id : null,
  };
}

const live = new Set(); // process groups of running agents

// Kills every agent the factory started. Called when the factory itself is interrupted.
export function killAgents() {
  for (const pid of live) {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      /* already gone */
    }
  }
  live.clear();
}

function spawnAgent(cmd, args, input, cwd, timeoutMs, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, stdio: ["pipe", "pipe", "pipe"], detached: true, env });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const kill = (sig) => {
      try {
        process.kill(-child.pid, sig); // the whole group, so tool subprocesses die too
      } catch {
        /* already gone */
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill("SIGTERM");
      setTimeout(() => kill("SIGKILL"), 2000).unref();
    }, timeoutMs);
    if (child.pid) live.add(child.pid);
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.stdin.on("error", () => {});
    child.on("error", (e) => {
      live.delete(child.pid);
      clearTimeout(timer);
      reject(new FactoryError("agent_failed", `cannot start ${cmd}: ${e.message}`));
    });
    child.on("close", (code) => {
      live.delete(child.pid);
      clearTimeout(timer);
      resolve({ stdout, stderr, code: code ?? 1, timedOut });
    });
    child.stdin.end(input);
  });
}

export async function runAgent({ stage, prompt, systemPrompt = "", schema, cwd, config, repo, budgetUsd, extraAllowed = [] }) {
  const budget = budgetUsd ?? config.limits.agentCallUsd;
  const declared = stage === "build" || stage === "verify" ? Object.values(config.verify).filter(Boolean) : [];
  const { tools, allowed, disallowed } = stageTools(stage, repo, [...extraAllowed, ...declared]);
  const timeoutMs = config.limits.stageMinutes * 60_000;
  const custom = config.agent.command;

  // What to run for one attempt that may spend at most `attemptBudget`.
  const callFor = (attemptBudget) => {
    if (custom) {
      const [cmd, ...base] = Array.isArray(custom) ? custom : custom.trim().split(/\s+/);
      const input = JSON.stringify({ stage, prompt, systemPrompt, schema, cwd, allowedTools: allowed, disallowedTools: disallowed, budgetUsd: attemptBudget });
      return { cmd, args: [...base, stage], input };
    }
    const args = buildClaudeArgs({ schema, systemPrompt, model: config.models[stage], budgetUsd: attemptBudget, tools, allowed, disallowed });
    return { cmd: "claude", args, input: prompt };
  };

  // Everything a call spends, across its attempts, stays within `budget`.
  let spent = 0;
  const withCost = (e) => {
    e.costUsd = spent;
    return e;
  };
  for (let attempt = 1; attempt <= 2; attempt++) {
    const attemptBudget = budget - spent;
    const { cmd, args, input } = callFor(attemptBudget);
    let r;
    try {
      r = await spawnAgent(cmd, args, input, cwd, timeoutMs, custom ? cleanEnv() : agentEnv());
    } catch (e) {
      throw withCost(e);
    }
    if (r.timedOut) {
      spent += attemptBudget; // it ran the whole time and reported nothing: assume it used its full budget
      throw withCost(new FactoryError("agent_failed", `agent timeout after ${config.limits.stageMinutes} minute(s) in stage ${stage}`));
    }
    let reported = null;
    try {
      const j = JSON.parse(r.stdout);
      if (typeof j.total_cost_usd === "number") reported = j.total_cost_usd;
    } catch {
      /* no JSON, so no reported cost */
    }
    try {
      const parsed = parseAgentResult(r.stdout, r.code, schema);
      spent += parsed.costUsd ?? attemptBudget;
      return { output: parsed.output, costUsd: spent };
    } catch (e) {
      // A process that exits non-zero without reporting a cost did no work; bad output from a clean exit is charged in full.
      spent += reported ?? (r.code === 0 ? attemptBudget : 0);
      if (e.code === "agent_invalid_output" && attempt === 1 && budget - spent > 1e-9) continue; // one retry, within what is left
      throw withCost(e);
    }
  }
}
