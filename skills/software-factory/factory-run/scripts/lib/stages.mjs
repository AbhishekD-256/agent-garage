// The pipeline for one task: baseline, analyse, spec, build, verify, review, fix, integrate.
// Each stage returns the name of the next stage (or "done"). The stage name is saved in the task's
// state.json before it runs, so a crashed run resumes at the stage it was in.
import { readFileSync, writeFileSync, mkdirSync, existsSync, cpSync, appendFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { FactoryError } from "./errors.mjs";
import { cleanEnv } from "./env.mjs";
import {
  git,
  addWorktree,
  removeWorktree,
  commitAll,
  changedFiles,
  diffPatch,
  mergeIntoIntegration,
  integrationWorktree,
  resetIntegration,
} from "./git.mjs";
import { readState, updateState, taskDir, appendLog, addTask, listTasks } from "./state.mjs";
import { SCHEMAS } from "./schemas.mjs";
import { runAgent } from "./agent.mjs";
import { checkSpec, checkTamper, checkPackageScripts, isTestFile, recordFailure } from "./checks.mjs";
import { parseRemote, secretScan, secretScanText, redact, redactUrl, ghRepoSlug, prListJq, buildPrBody } from "./ship.mjs";
import { loadPrompt, analystPrompt, specPrompt, builderPrompt, fixPrompt, verifierPrompt, reviewerPrompt } from "./prompts.mjs";

// ctx = { repo, id, config, ledger }
const blocked = (reason) => new FactoryError("blocked", reason);
const file = (c, name) => join(taskDir(c.repo, c.id), name);
const readText = (c, name) => readFileSync(file(c, name), "utf8");
const readJson = (c, name) => JSON.parse(readText(c, name));
const writeText = (c, name, text) => writeFileSync(file(c, name), text);
const branchOf = (c) => `factory/${c.id}`;
const holdoutPath = (c) => join(c.repo, ".factory/holdout", `${c.id}.md`);
const worktree = (c) => addWorktree(c.repo, c.id, branchOf(c), c.config.git.integrationBranch);

function cleanWorktree(wt) {
  git(wt, ["reset", "--hard", "-q"]);
  git(wt, ["clean", "-fdq"]);
}

// Config commands first; the plan may fill in only the ones the project does not have yet.
function effectiveVerify(c) {
  const v = { ...c.config.verify };
  if (existsSync(file(c, "plan.json"))) {
    const proposed = readJson(c, "plan.json").verifyCommands ?? {};
    for (const k of ["test", "lint", "build"]) if (!v[k] && proposed[k]) v[k] = proposed[k];
  }
  return v;
}

// Verify commands come from the owner's config (or the plan), so they run through a shell.
// Task text never does.
function runCommand(cwd, command, minutes) {
  const r = spawnSync("sh", ["-c", command], {
    cwd,
    encoding: "utf8",
    timeout: minutes * 60_000,
    killSignal: "SIGKILL",
    maxBuffer: 64 * 1024 * 1024,
    env: cleanEnv(),
  });
  const text = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  return { code: r.status ?? (r.signal ? 124 : 1), tail: text.slice(-2000) };
}

function runVerifyCommands(c, cwd, verify) {
  const results = [];
  for (const name of ["setup", "test", "lint", "build"]) {
    const command = verify[name];
    if (!command || !command.trim()) continue;
    const r = runCommand(cwd, command, c.config.limits.stageMinutes);
    results.push({ name, command, code: r.code, tail: r.tail });
    appendLog(c.repo, c.id, "verify", { event: "command", name, command, code: r.code });
    if (name === "setup" && r.code !== 0) break;
  }
  return { ok: results.every((r) => r.code === 0), results };
}

const failureText = (results) => {
  const f = results.find((r) => r.code !== 0);
  return f ? `${f.name} (${f.command}) exited ${f.code}` : "";
};

function charge(c, usd) {
  c.ledger.add(usd);
  updateState(c.repo, c.id, { costUsd: readState(c.repo, c.id).costUsd + usd });
}

// Every model call goes through here: budget check, per-call cap, cost accounting, logging.
async function callAgent(c, stage, { prompt, systemPrompt, schema, cwd }) {
  const spent = readState(c.repo, c.id).costUsd;
  const gate = c.ledger.check(spent);
  if (!gate.ok) {
    const e = new FactoryError("budget", gate.reason);
    e.scope = gate.reason.startsWith("task") ? "task" : "run";
    throw e;
  }
  try {
    const r = await runAgent({
      stage,
      prompt,
      systemPrompt,
      schema,
      cwd,
      config: c.config,
      repo: c.repo,
      budgetUsd: c.ledger.callBudget(spent),
    });
    charge(c, r.costUsd);
    appendLog(c.repo, c.id, stage, { event: "agent", costUsd: r.costUsd });
    return r.output;
  } catch (e) {
    if (typeof e.costUsd === "number") charge(c, e.costUsd);
    appendLog(c.repo, c.id, stage, { event: "agent_error", code: e.code, message: e.message });
    throw e;
  }
}

// ---- stages ---------------------------------------------------------------------------------

async function baseline(c) {
  const wt = worktree(c);
  // Greenfield projects have no test command yet; the plan will propose one.
  if (c.config.verify.test) {
    const v = runVerifyCommands(c, wt, c.config.verify);
    if (!v.ok) throw blocked(`baseline red: ${failureText(v.results)}. Fix the project's own checks first.`);
  }
  return "analyse";
}

async function analyse(c) {
  const wt = worktree(c);
  const state = readState(c.repo, c.id);
  const out = await callAgent(c, "analyse", {
    prompt: analystPrompt({ task: readText(c, "task.md"), kind: state.kind }),
    systemPrompt: loadPrompt("analyst"),
    schema: SCHEMAS.analysis,
    cwd: wt,
  });
  writeText(c, "analysis.json", JSON.stringify(out, null, 2));

  if (out.verdict === "needs-info" || out.verdict === "reject") {
    const why = out.questions.length ? out.questions.join("; ") : "no reason given";
    throw blocked(`${out.verdict}: ${why}`);
  }
  if (out.verdict === "split") {
    const parts = out.parts ?? [];
    if (parts.length === 0) throw blocked("the analyst said split but gave no parts");
    const ids = [];
    let previous = null;
    for (const text of parts) {
      const child = addTask(c.repo, { text, kind: "idea", dependsOn: previous ? [previous.id] : [] });
      ids.push(child.id);
      previous = child;
    }
    removeWorktree(c.repo, c.id);
    updateState(c.repo, c.id, { status: "done", stage: "done", reason: `split into ${ids.join(", ")}` });
    return "done";
  }
  return "spec";
}

async function spec(c) {
  const wt = worktree(c);
  const state = readState(c.repo, c.id);
  const analysis = readJson(c, "analysis.json");
  let feedback = "";
  for (let attempt = 1; attempt <= 2; attempt++) {
    const out = await callAgent(c, "spec", {
      prompt: specPrompt({ task: readText(c, "task.md"), kind: state.kind, analysis, feedback, verify: c.config.verify }),
      systemPrompt: loadPrompt("spec-writer"),
      schema: SCHEMAS.specResult,
      cwd: wt,
    });
    const problems = checkSpec({ specMd: out.specMd, plan: out.plan, holdoutMd: out.holdoutMd, configTest: c.config.verify.test });
    if (problems.length > 0) {
      feedback = problems.join("\n");
      appendLog(c.repo, c.id, "spec", { event: "spec_check_failed", problems });
      continue;
    }
    writeText(c, "spec.md", out.specMd);
    writeText(c, "plan.json", JSON.stringify(out.plan, null, 2));
    mkdirSync(join(c.repo, ".factory/holdout"), { recursive: true });
    writeFileSync(holdoutPath(c), out.holdoutMd);
    if (c.config.gates.spec && !state.approvals.spec) {
      updateState(c.repo, c.id, { stage: "build" });
      throw blocked("awaiting approval: spec");
    }
    return "build";
  }
  throw blocked(`spec check failed: ${feedback.split("\n").join("; ")}`);
}

async function build(c) {
  const wt = worktree(c);
  const plan = readJson(c, "plan.json");
  const done = existsSync(file(c, "build.json")) ? readJson(c, "build.json").done : [];
  for (const pkg of plan.packages) {
    if (done.includes(pkg.id)) continue;
    cleanWorktree(wt); // start each package from the last commit, not from a crashed attempt
    const out = await callAgent(c, "build", {
      prompt: builderPrompt({
        task: readText(c, "task.md"),
        specMd: readText(c, "spec.md"),
        pkg,
        progress: existsSync(file(c, "progress.md")) ? readText(c, "progress.md") : "",
        verify: effectiveVerify(c),
      }),
      systemPrompt: loadPrompt("builder"),
      schema: SCHEMAS.buildResult,
      cwd: wt,
    });
    if (!out.done) throw blocked(`package ${pkg.id} not done: ${out.summary}`);
    appendFileSync(file(c, "progress.md"), `## ${pkg.id}: ${pkg.title}\n${out.summary}\n\n`);
    commitAll(wt, `factory: ${c.id} ${pkg.id}`);
    done.push(pkg.id);
    writeText(c, "build.json", JSON.stringify({ done }));
  }
  return "verify";
}

// Public scenario ids are S1, S2, ... in plan order. Holdout ids are H1, H2, ... and name the
// requirement they target in their heading ("## R1: title").
function expectedScenarios(c, plan) {
  const out = [];
  let n = 0;
  for (const r of plan.requirements) for (const text of r.scenarios) out.push({ id: `S${++n}`, kind: "public", requirement: r.id, text });
  const holdout = existsSync(holdoutPath(c)) ? readFileSync(holdoutPath(c), "utf8") : "";
  holdout
    .split(/^## /m)
    .slice(1)
    .forEach((section, i) => {
      const [head, ...rest] = section.split("\n");
      const requirement = head.includes(":") ? head.split(":")[0].trim() : "unknown";
      out.push({ id: `H${i + 1}`, kind: "holdout", requirement, text: `${head}\n${rest.join("\n")}`.trim() });
    });
  return out;
}

async function verifyStage(c) {
  const wt = worktree(c);
  const plan = readJson(c, "plan.json");
  const commands = runVerifyCommands(c, wt, effectiveVerify(c));
  const expected = expectedScenarios(c, plan);
  let reported = [];
  // If the project's own checks are red, the builder fixes those first; no point paying a verifier.
  if (commands.ok) {
    const summary = commands.results.map((r) => `- ${r.name} (${r.command}): exit ${r.code}`).join("\n");
    const out = await callAgent(c, "verify", {
      prompt: verifierPrompt({ specMd: readText(c, "spec.md"), scenarios: expected, commandResults: summary }),
      systemPrompt: loadPrompt("verifier"),
      schema: SCHEMAS.verify,
      cwd: wt,
    });
    reported = out.scenarios;
  }
  // Commands (the project's, or ones the verifier ran) leave build output behind. A fix round commits
  // everything in the worktree, so start it from the last commit.
  cleanWorktree(wt);
  const scenarios = expected.map((s) => {
    const r = reported.find((x) => x.id === s.id);
    const base = { id: s.id, kind: s.kind, requirement: s.requirement };
    if (!commands.ok) return { ...base, status: "fail", command: "", evidence: "", observed: "not run: the project's own checks failed" };
    if (!r) return { ...base, status: "fail", command: "", evidence: "", observed: "the verifier returned no result for this scenario" };
    if (r.status === "pass" && (!r.command.trim() || !r.evidence.trim())) {
      return { ...base, ...r, kind: s.kind, status: "fail", observed: "a pass was claimed without a command and evidence" };
    }
    return { ...base, ...r, kind: s.kind };
  });
  const passed = commands.ok && scenarios.every((s) => s.status === "pass");
  writeText(c, "verify.json", JSON.stringify({ commands: commands.results, scenarios, passed }, null, 2));
  return passed ? "review" : "fix";
}

async function review(c) {
  const wt = worktree(c);
  const plan = readJson(c, "plan.json");
  const base = git(wt, ["merge-base", c.config.git.integrationBranch, "HEAD"]).stdout.trim();
  const patch = diffPatch(wt, base);
  const changes = changedFiles(wt, base);
  const tamper = checkTamper(changes, patch, { testChanges: plan.testChanges ?? [] });
  // Parsed comparison of package.json scripts catches what line-level patch checks miss (a repeated key).
  for (const ch of changes.filter((x) => x.status === "M" && /(^|\/)package\.json$/.test(x.path))) {
    const before = git(wt, ["show", `${base}:${ch.path}`], { allowFail: true }).stdout;
    tamper.push(...checkPackageScripts(before, readFileSync(join(wt, ch.path), "utf8"), ch.path));
  }
  // A project that had no tests must come out of its first task with some, or "the test command passes" means nothing.
  if (!c.config.verify.test && !changes.some((x) => x.status === "A" && isTestFile(x.path))) {
    tamper.push("no test files were added, although the project had no test command before this task");
  }
  let findings;
  if (tamper.length > 0) {
    // The script's own check found it; no need to pay an agent to say the same.
    findings = tamper.map((claim) => ({
      severity: "blocker",
      file: "(diff)",
      claim,
      fix: "Restore the original test or configuration. A test may only be deleted if the spec lists it under testChanges.",
    }));
  } else {
    const out = await callAgent(c, "review", {
      prompt: reviewerPrompt({ specMd: readText(c, "spec.md"), patch }),
      systemPrompt: loadPrompt("reviewer"),
      schema: SCHEMAS.review,
      cwd: wt,
    });
    findings = out.findings;
  }
  writeText(c, "review.json", JSON.stringify({ findings, tamper }, null, 2));
  return findings.some((f) => f.severity === "blocker") ? "fix" : "integrate";
}

function lastProblems(c) {
  const parts = [];
  if (existsSync(file(c, "verify.json"))) {
    const v = readJson(c, "verify.json");
    for (const r of v.commands) if (r.code !== 0) parts.push(`${r.name} failed`);
    for (const s of v.scenarios) if (s.status !== "pass") parts.push(`${s.id} ${s.status}`);
  }
  if (existsSync(file(c, "review.json"))) {
    for (const f of readJson(c, "review.json").findings) if (f.severity === "blocker") parts.push(f.claim);
  }
  return parts.join("; ").slice(0, 300) || "unknown";
}

async function fix(c) {
  const max = c.config.limits.maxFixRounds;
  const state = readState(c.repo, c.id);
  if (state.fixRounds >= max) throw blocked(`fix rounds exhausted (maxFixRounds ${max}): ${lastProblems(c)}`);
  const wt = worktree(c);
  cleanWorktree(wt);
  const findings = existsSync(file(c, "review.json")) ? readJson(c, "review.json").findings.filter((f) => f.severity === "blocker") : [];
  const failures = [];
  if (existsSync(file(c, "verify.json"))) {
    const v = readJson(c, "verify.json");
    for (const r of v.commands) if (r.code !== 0) failures.push(`${r.name} (${r.command}) exited ${r.code}:\n${r.tail}`);
    for (const s of v.scenarios) {
      if (s.status === "pass") continue;
      // Hidden scenarios are described by requirement and observed behaviour only.
      failures.push(
        s.kind === "holdout"
          ? `a hidden check for requirement ${s.requirement} failed; observed: ${s.observed}`
          : `scenario ${s.id} (requirement ${s.requirement}) failed; observed: ${s.observed}`,
      );
    }
  }
  await callAgent(c, "build", {
    prompt: fixPrompt({ specMd: readText(c, "spec.md"), findings, failures }),
    systemPrompt: loadPrompt("builder"),
    schema: SCHEMAS.buildResult,
    cwd: wt,
  });
  commitAll(wt, `factory: ${c.id} fix round ${state.fixRounds + 1}`);
  updateState(c.repo, c.id, { fixRounds: state.fixRounds + 1 });
  for (const f of ["verify.json", "review.json"]) rmSync(file(c, f), { force: true });
  return "verify";
}

async function integrate(c) {
  const state = readState(c.repo, c.id);
  if (c.config.gates.merge && !state.approvals.merge) throw blocked("awaiting approval: merge");
  const integration = c.config.git.integrationBranch;
  const branch = branchOf(c);
  const markerFile = file(c, "integrate.json");
  const marker = existsSync(markerFile) ? readJson(c, "integrate.json") : null;
  const merged = git(c.repo, ["merge-base", "--is-ancestor", branch, integration], { allowFail: true }).code === 0;

  // `before` is where the integration branch was; we write it down first, so a run killed between the
  // merge and the end of verify can still tell the merge was never verified, and can undo it.
  let before = null;
  let path = null;
  if (!merged) {
    before = git(c.repo, ["rev-parse", integration]).stdout.trim();
    writeText(c, "integrate.json", JSON.stringify({ before, verified: false }));
    const r = mergeIntoIntegration(c.repo, branch, integration);
    if (!r.ok) {
      recordFailure(c.repo);
      throw blocked(`merge conflict: ${r.detail.slice(0, 300)}`);
    }
    path = r.path;
  } else if (marker && !marker.verified) {
    before = marker.before;
    path = integrationWorktree(c.repo, integration);
  }
  if (path) {
    // The task passed in its own worktree; it must also pass merged with everything already integrated.
    const v = runVerifyCommands(c, path, effectiveVerify(c));
    if (!v.ok) {
      resetIntegration(c.repo, before);
      recordFailure(c.repo);
      throw blocked(`integration verify failed: ${failureText(v.results)}`);
    }
    writeText(c, "integrate.json", JSON.stringify({ before, verified: true }));
  }

  const archive = join(c.repo, ".factory/done", c.id);
  mkdirSync(archive, { recursive: true });
  for (const f of ["task.md", "analysis.json", "spec.md", "plan.json", "verify.json", "review.json", "progress.md", "integrate.json"]) {
    if (existsSync(file(c, f))) cpSync(file(c, f), join(archive, f));
  }
  if (existsSync(holdoutPath(c))) cpSync(holdoutPath(c), join(archive, "holdout.md"));
  removeWorktree(c.repo, c.id);
  if (c.config.ship.enabled) return "ship";
  updateState(c.repo, c.id, { status: "done", stage: "done", reason: null });
  return "done";
}

// Runs gh (from ship.ghCommand) in the project. Returns the exit code and output; never throws.
function ghCall(c, args) {
  const gh = c.config.ship.ghCommand;
  const [cmd, ...base] = Array.isArray(gh) ? gh : gh.trim().split(/\s+/);
  const r = spawnSync(cmd, [...base, ...args], { cwd: c.repo, encoding: "utf8", env: cleanEnv(), timeout: 120_000 });
  if (r.error) return { code: 127, stdout: "", stderr: String(r.error.message) };
  return { code: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

// The only place the factory sends anything off the machine. It runs only when ship.enabled is true,
// pushes exactly one branch (factory/<id>) to the configured remote, and opens one PR. No model is involved.
async function ship(c) {
  const cfg = c.config.ship;
  const branch = branchOf(c);
  const fail = (why) => blocked(`ship failed: ${redact(why)}`);

  if (!cfg.enabled) {
    // The owner turned shipping off (possibly while this task waited here): the work is finished locally.
    updateState(c.repo, c.id, { status: "done", stage: "done", reason: null });
    return "done";
  }

  const remotes = git(c.repo, ["remote"]).stdout.split("\n").map((x) => x.trim()).filter(Boolean);
  if (!remotes.includes(cfg.remote)) throw fail(`remote "${cfg.remote}" does not exist in this project`);

  // Check every URL the remote can use: where it fetches from and, separately, where a push really goes.
  const urlsOf = (flags) => git(c.repo, ["remote", "get-url", ...flags, cfg.remote]).stdout.split("\n").map((x) => x.trim()).filter(Boolean);
  const fetchUrls = urlsOf(["--all"]);
  const pushUrls = urlsOf(["--push", "--all"]);
  for (const [what, list] of [["remote", fetchUrls], ["push URL", pushUrls]]) {
    for (const u of list) {
      const p = parseRemote(u);
      if (cfg.expectOwner && (p?.owner ?? "").toLowerCase() !== cfg.expectOwner.toLowerCase()) {
        throw fail(`the ${what} ${redactUrl(u)} belongs to "${p?.owner ?? "an unknown owner"}", not the expected "${cfg.expectOwner}"`);
      }
      if (p && p.host.toLowerCase() !== cfg.expectHost.toLowerCase()) {
        throw fail(`the ${what} host "${p.host}" is not the expected "${cfg.expectHost}"`);
      }
    }
  }
  const parsed = parseRemote(pushUrls[0] ?? fetchUrls[0] ?? "");
  const slug = ghRepoSlug(parsed);
  const repoArgs = slug ? ["--repo", slug] : []; // pin gh to this remote's repository

  if (ghCall(c, ["auth", "status"]).code !== 0) throw fail("gh is not installed or not signed in (run `gh auth login`)");
  const who = ghCall(c, ["api", "user", "--jq", ".login"]);
  const account = who.code === 0 && who.stdout.trim() ? who.stdout.trim() : "unknown";
  if (cfg.expectAccount && account.toLowerCase() !== cfg.expectAccount.toLowerCase()) {
    throw fail(`gh is signed in as "${account}", not the expected "${cfg.expectAccount}"`);
  }
  const where = slug ?? redactUrl(pushUrls[0] ?? fetchUrls[0] ?? "");
  appendLog(c.repo, c.id, "ship", { event: "preflight", account, remote: cfg.remote, where });
  c.onNote?.(`ship: ${branch} to ${cfg.remote} (${where}) as ${account}`);

  let base = cfg.base;
  if (!base) {
    const head = git(c.repo, ["symbolic-ref", "--short", `refs/remotes/${cfg.remote}/HEAD`], { allowFail: true });
    if (head.code === 0) base = head.stdout.trim().replace(`${cfg.remote}/`, "");
  }
  if (!base) {
    const r = ghCall(c, ["repo", "view", ...(slug ? [slug] : []), "--json", "defaultBranchRef", "--jq", ".defaultBranchRef.name"]);
    if (r.code === 0 && r.stdout.trim()) base = r.stdout.trim();
  }
  if (!base) throw fail("the base branch is unknown: set ship.base in .factory/factory.json");
  if (base === branch) throw fail("the base branch and the task branch are the same");

  const finish = (prUrl) => {
    updateState(c.repo, c.id, {
      status: "done",
      stage: "done",
      reason: null,
      prUrl,
      ship: { account, remote: cfg.remote, repo: where },
    });
    return "done";
  };

  // An open PR for this branch from this remote's owner already exists (a retry): reuse it.
  const existing = ghCall(c, [
    "pr", "list", ...repoArgs, "--head", branch, "--state", "open", "--json", "url,headRepositoryOwner", "--jq", prListJq(parsed?.owner),
  ]);
  if (existing.code === 0 && existing.stdout.trim()) return finish(existing.stdout.trim().split("\n")[0]);

  const marker = existsSync(file(c, "integrate.json")) ? readJson(c, "integrate.json") : null;
  const patch = marker ? git(c.repo, ["diff", "--no-color", `${marker.before}...${branch}`]).stdout : "";
  if (!patch.trim()) throw fail("the task made no changes (or has no merge record), so there is nothing to open a PR for");

  const earlier = listTasks(c.repo)
    .filter((t) => t.id < c.id && t.status === "done" && !t.prUrl)
    .filter((t) => git(c.repo, ["merge-base", "--is-ancestor", `factory/${t.id}`, branch], { allowFail: true }).code === 0)
    .map((t) => t.id);
  const body = buildPrBody(c.repo, c.id, { verify: effectiveVerify(c), includes: earlier });

  if (cfg.secretScan) {
    // Scan what a push would actually send: every commit not already on the remote, plus the PR text.
    git(c.repo, ["fetch", "--quiet", "--no-tags", cfg.remote, `+refs/heads/*:refs/remotes/${cfg.remote}/*`], { allowFail: true });
    const history = git(c.repo, ["log", "-p", "-m", "--no-color", "--no-ext-diff", "--format=commit:%H", branch, "--not", `--remotes=${cfg.remote}`], { allowFail: true });
    if (history.code !== 0) throw fail("could not read the history to scan it for secrets");
    const parts = [
      ...secretScan(history.stdout).slice(0, 5).map((h) => `${h.kind} in ${h.file}:${h.line}${h.commit ? ` (commit ${h.commit})` : ""}`),
      ...secretScanText(body).slice(0, 3).map((h) => `${h.kind} in the PR description (line ${h.line})`),
    ];
    if (parts.length > 0) {
      throw fail(`possible secret(s): ${parts.join("; ")}. Nothing was pushed. Remove them or turn off ship.secretScan, then unblock.`);
    }
  }
  writeText(c, "pr-body.md", body);

  const tip = git(c.repo, ["rev-parse", branch]).stdout.trim();
  const ls = git(c.repo, ["ls-remote", "--heads", cfg.remote, `refs/heads/${branch}`], { allowFail: true });
  if (ls.code !== 0) throw fail(`cannot reach the remote "${cfg.remote}": ${ls.stderr.trim().slice(0, 200)}`);
  const remoteSha = ls.stdout.trim().split(/\s+/)[0] || null;
  if (remoteSha && remoteSha !== tip) throw fail(`${branch} already exists on ${cfg.remote} with different commits`);
  if (!remoteSha) {
    if (!branch.startsWith("factory/") || branch === base) throw fail(`refusing to push "${branch}"`);
    try {
      // One explicit branch. Never forced; no tags, submodules or pre-push hooks from the user's git config.
      git(c.repo, ["push", "--no-verify", "--no-follow-tags", "--no-recurse-submodules", cfg.remote, `${branch}:refs/heads/${branch}`]);
    } catch (e) {
      throw fail(`git push failed: ${e.message}`);
    }
  }

  const title = `[factory] ${readText(c, "task.md").trim().split("\n")[0].slice(0, 72)}`;
  const pr = ghCall(c, [
    "pr", "create", ...repoArgs, ...(cfg.draft ? ["--draft"] : []),
    "--base", base, "--head", branch, "--title", title, "--body-file", file(c, "pr-body.md"),
  ]);
  if (pr.code !== 0) {
    throw fail(`gh pr create failed: ${pr.stderr.trim().slice(0, 300)}. ${branch} is already pushed; run \`factory unblock ${c.id}\` to retry.`);
  }
  return finish(pr.stdout.trim().split("\n").pop().trim());
}

const STAGES = { baseline, analyse, spec, build, verify: verifyStage, review, fix, integrate, ship };

// Runs a task to "done" or "blocked". A run-wide budget stop is rethrown so the queue loop can stop;
// the task stays queued at its current stage and resumes there next time.
export async function runTask(c) {
  updateState(c.repo, c.id, { status: "running", reason: null });
  try {
    for (;;) {
      const stage = readState(c.repo, c.id).stage ?? "baseline";
      if (!STAGES[stage]) throw new FactoryError("bad_state", `task is at an unknown stage "${stage}"`);
      updateState(c.repo, c.id, { stage });
      const next = await STAGES[stage](c);
      if (next === "done") return "done";
      updateState(c.repo, c.id, { stage: next });
    }
  } catch (e) {
    if (!(e instanceof FactoryError)) throw e;
    appendLog(c.repo, c.id, "run", { event: "stopped", code: e.code, message: e.message });
    if (e.code === "budget" && e.scope === "run") {
      updateState(c.repo, c.id, { status: "queued", reason: e.message });
      throw e;
    }
    const reason = e.code === "blocked" || e.code === "budget" ? e.message : `${e.code}: ${e.message}`;
    updateState(c.repo, c.id, { status: "blocked", reason });
    return "blocked";
  }
}
