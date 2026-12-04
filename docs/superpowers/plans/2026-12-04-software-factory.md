# Local Software Factory Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build `factory-run`, a skill whose Node script takes a task from plain words to verified commits on a local `factory/integration` branch, with no human step and no network call except the model.

**Architecture:** A dependency-free Node ESM script owns the pipeline (analyse, spec, build, verify, review, fix, integrate). Each stage starts a fresh `claude -p` through one adapter, in a per-task git worktree outside the repo. State is plain files under `.factory/`. Checks that matter (tamper, schema, rails, budget, circuit breaker) are code, not agents. A stub agent makes the whole pipeline testable with no model calls.

**Tech Stack:** Node 22 (`node:test`, `node:child_process`, `node:fs`), git 2.50, `claude` CLI 2.1.331. No npm dependencies.

**Spec:** `docs/superpowers/specs/2026-12-04-software-factory-design.md`

## Global Constraints

- Skill folder: `skills/software-factory/factory-run/`; name `factory-run`; `metadata.category: software-factory`; description at most 1024 characters.
- Node ESM (`.mjs`), no dependencies, no `package.json` install step. POSIX only (macOS, Linux).
- Every subprocess uses `spawn`/`spawnSync` with an argument array and no shell, so task text never reaches a shell.
- Defaults: `maxFixRounds` 2, `agentCallUsd` 2, `taskUsd` 8, `runUsd` 25, `stageMinutes` 20; `gates.spec` and `gates.merge` both `false`; integration branch `factory/integration`.
- Hard rails, not configurable: never `git push`; never add or edit remotes; never touch the checked-out branch or its working tree; agents get no `WebFetch` or `WebSearch`; holdout text never goes in a builder prompt.
- Circuit breaker: more than 2 failed integrations in 24 hours pauses the queue; `factory unblock --breaker` clears it.
- Calls from the spec's "Calls added after the builder check" section apply: task branches fork from the `factory/integration` tip; `.factory/` is excluded via `.git/info/exclude` (never `.gitignore`), and there is no `init --track`; `verify.setup` runs as code in the worktree before verify; the verify commands run on the integration tip before any agent works on a task, and a red baseline blocks the task early; `split` auto-queues at most 5 child tasks, each depending on the previous; a blocked task never halts the queue and its dependants are blocked with `depends on <id>`; gates are implemented through `blocked` + `awaiting approval: <gate>` and `factory approve <id>`; v1 targets are command-line tools, libraries and test suites only.
- Tamper policy: hard fail on a deleted test file (unless listed in `plan.testChanges`), an added skip marker, a net loss of assertions in a test file, any change to `.factory/**` or CI config, and any modification or deletion of existing lint or test config. Adding tests, new lint or test config, and dependencies is allowed.
- Holdouts: 3 to 8 per task, stored in `.factory/holdout/<id>.md`. Worktrees live in `<repo>.factory-worktrees/<id>/`.
- A verify "pass" without a command and an output excerpt counts as a fail.
- Real `claude` calls happen only in Task 9, after the owner approves a spend cap. Do not call `claude` before that.
- No commits or pushes until the owner asks (session rule). Leave changes on branch `feat/software-factory`, uncommitted.
- Documented `claude -p` facts only (verified against the docs): `--output-format json` returns `result`, `session_id`, `total_cost_usd`; `--json-schema` puts the validated object in `structured_output` and omits the field when it fails; `--permission-mode acceptEdits` plus `--allowedTools` allows edits and listed commands; a call that is not allowed is denied, not prompted; Bash rules look like `Bash(git diff *)`; path rules look like `Read(//abs/path/**)`; deny beats allow; `--bare` needs an API key, so do not use it. Turn count and error flags are not documented: never depend on them.

## Review Focus

1. A project with no test command in the config and none proposed by the plan: the task parks as `blocked` with that reason and is never reported green. An empty folder passes only because the plan creates the test command.
2. Task text with quotes, newlines, `$()`, unicode and 20,000 characters passes through `add`, prompts and logs byte for byte.
3. The user's repo has uncommitted changes, is on a detached HEAD, or has no commits: the factory refuses with a clear message, or (empty folder in `init`) creates the first commit, and never alters the user's working tree.
4. A second `run` while one is active is refused; a lock left by a dead process is reclaimed.
5. The agent exits non-zero, prints non-JSON, returns an empty `structured_output`, or exceeds the stage timeout: the stage fails loudly after one retry, never "succeeds".

---

## File structure

| File (under `skills/software-factory/factory-run/`) | Responsibility |
|---|---|
| `scripts/factory.mjs` | CLI: parse args, dispatch commands, print output |
| `scripts/lib/errors.mjs` | `FactoryError` with a `code` |
| `scripts/lib/config.mjs` | defaults, load and validate `factory.json`, verify-command detection, `init` |
| `scripts/lib/state.mjs` | task folders, atomic state writes, queue, lock, logs, ledger files |
| `scripts/lib/git.mjs` | all git calls, worktrees, snapshots, merge |
| `scripts/lib/schemas.mjs` | stage output schemas and a small validator |
| `scripts/lib/checks.mjs` | spec check, tamper check, rails check, budget ledger, circuit breaker |
| `scripts/lib/agent.mjs` | the `claude -p` adapter, the command-stub adapter, retry, timeout |
| `scripts/lib/stages.mjs` | the seven stage functions and `runTask` |
| `scripts/lib/run.mjs` | queue loop, resume, caps, breaker, status text |
| `prompts/*.md` | analyst, spec-writer, builder, verifier, reviewer |
| `templates/factory.json` | the default config, written by `init` |
| `tests/*.test.mjs`, `tests/helpers.mjs`, `tests/stub-agent.mjs` | tests and the scripted stub agent |
| `SKILL.md`, `references/design.md` | skill entry and the short rationale |

Stub agent contract (used by tests and by `agent.command`): run as `<command> <stage>`, request JSON on stdin `{stage, prompt, schema, cwd, allowedTools, disallowedTools}`, response JSON on stdout `{result, structured_output, total_cost_usd}`. It may edit files in `cwd`. Behaviour comes from env var `STUB_SCRIPT` (path to a JSON file mapping stage to a canned response or a named action).

---

### Task 1: Errors, config and `init`

**Files:**
- Create: `scripts/lib/errors.mjs`, `scripts/lib/config.mjs`, `templates/factory.json`, `tests/helpers.mjs`, `tests/config.test.mjs`

**Interfaces:**
- Produces: `class FactoryError extends Error { code: string }`; `DEFAULTS: Config`; `loadConfig(repoDir: string): Config`; `detectVerify(repoDir: string): {test: string|null, lint: string|null, build: string|null}`; `initProject(repoDir: string): {created: string[]}`; test helper `makeRepo(files?: Record<string,string>): string` (temp git repo with one commit, returns path), `makeEmptyDir(): string`.

- [ ] **Step 1: Write failing tests in `tests/config.test.mjs`**
  - `loadConfig returns defaults when no file`: `assert.equal(loadConfig(repo).limits.maxFixRounds, 2)`; `.gates.spec === false`; `.git.integrationBranch === 'factory/integration'`.
  - `loadConfig merges and validates`: file with `{"limits":{"taskUsd":3}}` gives `taskUsd 3` and keeps other defaults; `{"limits":{"taskUsd":-1}}` throws `FactoryError` with `code === 'bad_config'`.
  - `detectVerify reads package.json scripts`: `{"scripts":{"test":"x","lint":"y"}}` gives `{setup:null, test:'npm test', lint:'npm run lint', build:null}`; with a `package-lock.json` present `setup` is `'npm ci'`.
  - `detectVerify finds python, cargo, make`: `pyproject.toml` gives `test: 'python -m pytest'`; `Cargo.toml` gives `cargo test`; `Makefile` with a `test:` target gives `make test`.
  - `init in empty dir makes a git repo with a first commit and excludes .factory`: after `initProject(makeEmptyDir())`, `git rev-parse HEAD` succeeds, `.git/info/exclude` contains `.factory/`, no `.gitignore` is created, `.factory/factory.json` exists. In an existing repo `git status --porcelain` is still empty after `init` (the user's branch is untouched).
  - `init creates the integration branch from HEAD without switching`: branch `factory/integration` exists, current branch unchanged.
  - `init refuses a dirty tree` (Review Focus 3): uncommitted file makes `initProject` throw `code === 'dirty_tree'`; a detached HEAD throws `code === 'detached_head'`.
  - `init is idempotent`: second call returns `created: []` and does not overwrite an edited `factory.json`.
- [ ] **Step 2: Run** `node --test tests/config.test.mjs` from the skill folder. Expected: FAIL, modules not found.
- [ ] **Step 3: Implement** the three modules and the template. `loadConfig` deep-merges the file over `DEFAULTS` and checks that limits are positive numbers and models are non-empty strings. `initProject` runs `git init` and a first commit (with `-c user.name=factory -c user.email=factory@localhost` only when git has no identity) when the folder is not a repo, then appends `.factory/` to `.git/info/exclude`, writes `.factory/factory.json` from the template with `verify` from `detectVerify` (now including `setup`), and creates the integration branch with `git branch`.
- [ ] **Step 4: Run the tests.** Expected: all PASS.

### Task 2: State, queue, lock and logs

**Files:**
- Create: `scripts/lib/state.mjs`, `tests/state.test.mjs`

**Interfaces:**
- Consumes: `FactoryError`, `makeRepo`.
- Produces: `type TaskState = {id: string, status: 'queued'|'running'|'done'|'blocked', stage: string|null, kind: 'idea'|'spec', dependsOn: string[], approvals: {spec?: boolean, merge?: boolean}, fixRounds: number, costUsd: number, reason: string|null, updatedAt: string}`; `taskDir(repo, id): string`; `addTask(repo, {text: string, kind?: 'idea'|'spec', dependsOn?: string[]}): TaskState` (id `NNN-slug`, three digits, slug of the first words); `readState(repo, id): TaskState`; `updateState(repo, id, patch: Partial<TaskState>): TaskState` (atomic: temp file then rename); `listTasks(repo): TaskState[]` (sorted by id); `nextQueued(repo): TaskState|null` (lowest queued id whose `dependsOn` are all `done`; a queued task with a `blocked` dependency is returned with `reason` set to `depends on <id>` so the loop can block it); `acquireLock(repo): void` and `releaseLock(repo): void`; `appendLog(repo, id, stage, entry: object): void` (JSONL at `log/<stage>.jsonl`).

- [ ] **Step 1: Write failing tests**
  - `addTask numbers tasks and stores text byte for byte` (Review Focus 2): text with quotes, newlines, `$(rm -rf x)`, emoji and a 20,000-character body is read back from `task.md` equal; ids are `001-...`, `002-...`.
  - `updateState is atomic`: no `.tmp` file left after the call; a concurrent read never sees partial JSON (write 200 updates in a loop while reading; every read parses).
  - `nextQueued returns the lowest queued id and skips blocked and done`.
  - `nextQueued skips a task whose dependency is still queued, and flags one whose dependency is blocked`.
  - `addTask stores kind and dependsOn and defaults to idea and empty`.
  - `acquireLock refuses a live lock` (Review Focus 4): second `acquireLock` throws `code === 'locked'`.
  - `acquireLock reclaims a dead pid lock`: write `run.lock` with pid `999999`, then `acquireLock` succeeds.
  - `appendLog writes one JSON object per line`.
- [ ] **Step 2: Run** `node --test tests/state.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement** `state.mjs`. Liveness of a lock pid via `process.kill(pid, 0)`.
- [ ] **Step 4: Run the tests.** Expected: PASS.

### Task 3: Schemas, validator and spec check

**Files:**
- Create: `scripts/lib/schemas.mjs`, `tests/schemas.test.mjs`
- Create (second half of this task): `scripts/lib/checks.mjs` with `checkSpec` only; `tests/checks-spec.test.mjs`

**Interfaces:**
- Produces: `SCHEMAS: {analysis, plan, buildResult, verify, review}` (JSON Schema objects, below); `validate(schema, value): string[]` (empty array means valid; supports `type`, `required`, `properties`, `items`, `enum`, `minItems`, `maxItems`, `minLength`); `checkSpec(spec: {specMd: string, plan: Plan, holdoutMd: string, configTest: string|null}): string[]`.
- Shapes: `analysis = {verdict: 'ready'|'needs-info'|'split'|'reject', risk: 'low'|'medium'|'high', size: 'small'|'medium'|'large', assumptions: string[], questions: string[], parts: string[]}` (`parts` is required and non-empty only for `split`, at most 5); `plan = {packages: {id: string, title: string, files: string[], doneCheck: string}[], requirements: {id: string, scenarios: string[]}[], holdoutCount: number, testChanges: string[], verifyCommands?: {test?: string, lint?: string, build?: string}}`; `buildResult = {packageId: string, summary: string, done: boolean}`; `verify = {scenarios: {id: string, kind: 'public'|'holdout', status: 'pass'|'fail'|'unverifiable', command: string, evidence: string, observed: string}[]}`; `review = {findings: {severity: 'blocker'|'major'|'minor', file: string, claim: string, fix: string}[]}`.

- [ ] **Step 1: Write failing tests**
  - `validate accepts a good analysis and names each problem in a bad one`: `validate(SCHEMAS.analysis, {verdict:'maybe'})` returns messages mentioning `verdict` and each missing required key.
  - `validate checks nested arrays`: a `verify` with a scenario missing `status` yields a message with the path `scenarios[0].status`.
  - `checkSpec passes a well-formed spec`.
  - `checkSpec fails when a requirement has no scenario`, `when holdoutCount is not 3 to 8`, `when a package lists no files or no doneCheck`, `when holdoutMd has fewer sections than holdoutCount`. Each returns a message naming the id.
  - `checkSpec requires verifyCommands.test when the config has no test command` (Review Focus 1) and accepts a plan without it when `configTest` is set.
- [ ] **Step 2: Run both test files.** Expected: FAIL.
- [ ] **Step 3: Implement.** The holdout file is split into sections by lines starting `## ` for the count check.
- [ ] **Step 4: Run.** Expected: PASS.

### Task 4: Git layer

**Files:**
- Create: `scripts/lib/git.mjs`, `tests/git.test.mjs`

**Interfaces:**
- Consumes: `makeRepo`, `FactoryError`.
- Produces: `git(cwd: string, args: string[], opts?: {allowFail?: boolean}): {stdout: string, stderr: string, code: number}`; `snapshot(repo): {branch: string, head: string, remotes: string, dirty: boolean}`; `worktreePath(repo: string, id: string): string` (`<repo>.factory-worktrees/<id>`); `addWorktree(repo, id, branch: string, base: string): string`; `removeWorktree(repo, id): void`; `changedFiles(wt: string, base: string): {path: string, status: 'A'|'M'|'D'|'R'}[]`; `diffPatch(wt, base): string`; `commitAll(wt, message): boolean` (false when nothing to commit); `mergeIntoIntegration(repo, branch: string, integration: string): {ok: boolean, detail: string}` (done in its own worktree `<repo>.factory-worktrees/_integration`, never in the user's tree).

- [ ] **Step 1: Write failing tests (temp repos)**
  - `addWorktree creates the worktree outside the repo on a new branch from base`: path is a sibling of the repo, not inside it.
  - `snapshot reports branch, head, remotes, dirty` and changes `dirty` after editing a file.
  - `changedFiles reports added, modified and deleted files against base`.
  - `mergeIntoIntegration fast-forwards a clean branch and leaves the user's checked-out branch and working tree untouched`: same `HEAD`, same `git status --porcelain` before and after; integration branch contains the commit.
  - `mergeIntoIntegration reports a conflict without leaving a half-merge`: `ok === false` and the integration worktree is clean after.
  - `git() never goes through a shell`: an argument `"; touch pwned"` creates no file.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** with `spawnSync('git', args, {cwd})`. Merge uses `merge --no-ff`, and `merge --abort` on conflict.
- [ ] **Step 4: Run.** Expected: PASS.

### Task 5: Safety checks and budget

**Files:**
- Modify: `scripts/lib/checks.mjs` (add to Task 3's file)
- Create: `tests/checks.test.mjs`

**Interfaces:**
- Consumes: `snapshot`, `changedFiles`, `diffPatch` result shapes from Task 4.
- Produces: `checkTamper(changes: {path: string, status: string}[], patch: string, opts: {protectedGlobs: string[], testChanges: string[]}): string[]` (policy in Global Constraints: an added file under a protected glob is allowed unless it is under `.factory/` or CI config; a modified or deleted one is not); `checkRails(before: Snapshot, after: Snapshot): string[]`; `class Ledger { constructor(limits: Config['limits'], state: {runUsd: number}); add(taskUsd: number, callUsd: number): void; check(taskUsd: number): {ok: boolean, reason: string|null} }`; `recordFailure(repo: string, now?: number): void`; `breakerTripped(repo: string, now?: number): boolean`; `PROTECTED_GLOBS: string[]` (`.factory/**`, `.github/**`, lint and test config names such as `.eslintrc*`, `eslint.config.*`, `jest.config.*`, `vitest.config.*`, `pytest.ini`, `tox.ini`, `.mocharc*`).

- [ ] **Step 1: Write failing tests**
  - `checkTamper allows a deleted test file listed in testChanges, new test files, a new lint config file and a changed package.json`; it still flags `a modified existing lint config`.
  - `checkTamper flags a deleted test file`, `a changed protected path`, `an added skip marker` (patch contains `+  it.skip(`, `+@pytest.mark.skip`, `+  xit(`), and `removed assertions with no replacements` (patch removes three `expect(`/`assert` lines from a test file and adds none). A clean diff that adds tests returns `[]`.
  - `checkRails flags a changed branch, changed HEAD of the user's branch, or a new or changed remote`; identical snapshots return `[]`.
  - `Ledger stops at the task cap and at the run cap`, and reports which one: reason mentions `taskUsd` or `runUsd`.
  - `breaker trips on a third failure within 24h and not when the old ones are older than 24h`; state persists in `.factory/breaker.json`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** Test files are recognised by path (`test`, `tests`, `__tests__`, `.test.`, `.spec.`, `_test.`). Glob matching is a small hand-written matcher (`**`, `*`), no dependency.
- [ ] **Step 4: Run.** Expected: PASS.

### Task 6: Agent adapter

**Files:**
- Create: `scripts/lib/agent.mjs`, `tests/stub-agent.mjs`, `tests/agent.test.mjs`

**Interfaces:**
- Consumes: `validate`, `SCHEMAS`, `FactoryError`.
- Produces: `STAGE_TOOLS: Record<Stage, {allowed: string[], disallowed: string[]}>`; `buildClaudeArgs(opts: {stage: Stage, schema: object, systemPrompt: string, model: string, budgetUsd: number, allowed: string[], disallowed: string[]}): string[]`; `parseAgentResult(stdout: string, exitCode: number, schema: object): {output: object, costUsd: number, sessionId: string|null}` (throws `FactoryError` code `agent_failed` or `agent_invalid_output`); `runAgent(opts: {stage: Stage, prompt: string, schema: object, cwd: string, config: Config, repo: string, extraAllowed?: string[]}): Promise<{output: object, costUsd: number}>` (one retry on invalid output, kills the process at `stageMinutes`, uses `config.agent.command` when set, else `claude`).
- `Stage = 'analyse'|'spec'|'build'|'verify'|'review'`.

- [ ] **Step 1: Write failing tests**
  - `buildClaudeArgs includes the documented flags`: contains `-p`, `--output-format json`, `--json-schema <string>`, `--max-budget-usd 2`, `--model`, `--no-session-persistence`, `--append-system-prompt`, `--permission-mode acceptEdits`, `--disable-slash-commands`, `--strict-mcp-config`; never `--bare` or `bypassPermissions`.
  - `every stage denies push and web tools`: for all stages `disallowed` contains `Bash(git push *)`, `WebFetch`, `WebSearch`; build and verify `disallowed` also deny `Read(//<repo>/.factory/holdout/**)` when given the repo path; analyse and review have no `Edit` or `Write` in `allowed`.
  - `parseAgentResult returns structured_output and cost`; throws `agent_failed` on non-zero exit; throws `agent_invalid_output` on non-JSON, on a missing or empty `structured_output`, and on schema violations (Review Focus 5).
  - `runAgent with a stub command runs it, passes the request JSON on stdin, returns its output` (stub returns a valid analysis).
  - `runAgent retries once on invalid output, then throws`: stub returns bad JSON twice and a counter file shows exactly 2 calls.
  - `runAgent kills a hung stub at the timeout`: `stageMinutes` set to `0.01` (fractional allowed), expects `agent_failed` with `timeout` in the message.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** The stub `tests/stub-agent.mjs` reads `STUB_SCRIPT` and the stage arg, supports canned responses, actions `edit:<path>:<content>`, `exit:<n>`, `hang`, and a per-stage call counter file `STUB_COUNTER`. `runAgent` reads only `structured_output`, `total_cost_usd` and `session_id` from the claude JSON.
- [ ] **Step 4: Run.** Expected: PASS. No real `claude` call in this task.

### Task 7: Stages and `runTask`

**Files:**
- Create: `scripts/lib/stages.mjs`, `prompts/analyst.md`, `prompts/spec-writer.md`, `prompts/builder.md`, `prompts/verifier.md`, `prompts/reviewer.md`, `tests/stages.test.mjs`

**Interfaces:**
- Consumes: everything from Tasks 1 to 6.
- Produces: `runTask(ctx: {repo: string, id: string, config: Config, ledger: Ledger}): Promise<'done'|'blocked'>`; individual `analyse`, `spec`, `build`, `verifyStage`, `review`, `fix`, `integrate` functions, each `(ctx) => Promise<void>` that throws `FactoryError` code `stage_failed` or `blocked` (with a reason string); `loadPrompt(name: string): string`.
- Behaviours that are pinned: before any agent runs, a `baseline` step adds the task worktree from the integration tip, runs `verify.setup` (if set) and the verify commands as code, and blocks the task with reason `baseline red: <command>` if they fail. Analyse verdict `needs-info` or `reject` parks the task `blocked` with the questions as the reason; `split` queues the `parts` as child tasks (`addTask` with `dependsOn` chained to the previous child) and marks the parent `done` with reason `split into <ids>`. Spec writes `spec.md`, `plan.json` and `.factory/holdout/<id>.md`, then `checkSpec` must pass; for `kind: 'spec'` tasks the prompt says to keep the supplied requirements. Effective verify commands are the config values, with `plan.verifyCommands` filling only those that are `null`. Build runs one fresh agent per package in the task worktree, appends to `progress.md`, runs `commitAll`. Verify runs the configured commands first as code (a null `verify.test` blocks the task: Review Focus 1), then the verifier agent. A scenario `pass` with an empty `command` or `evidence` is rewritten to `fail`. Review runs `checkTamper` on the diff and fails the review on any message. The fix stage prompt contains reviewer findings verbatim and verifier failures as `requirement violated + observed`, and never holdout text. After `maxFixRounds` the task is `blocked`. Integrate re-runs the verify commands on the merged result, records `recordFailure` and blocks if they fail, otherwise merges, archives the spec to `.factory/done/<id>/`, removes the worktree. `gates.spec` or `gates.merge` set to true makes the task stop `blocked` with reason `awaiting approval: spec` or `merge` unless `state.approvals.<gate>` is already true. Review passes `testChanges` from the plan into `checkTamper`.

- [ ] **Step 1: Write failing tests (temp repo plus stub agent)**
  - `happy path`: stub scripts for all stages; `runTask` returns `'done'`; integration branch contains the builder's file; user's branch and tree unchanged; `state.status === 'done'`; `costUsd` equals the sum of stub costs.
  - `analyse needs-info parks the task`: status `blocked`, reason contains the question.
  - `no test command blocks the task` (Review Focus 1): `verify.test = null` and a plan without `verifyCommands` gives `blocked`, reason mentions `test command`. With the plan proposing `verifyCommands.test` the task proceeds (empty-folder case).
  - `a red baseline blocks before any build call`: stub counters show no build or verify agent calls; reason starts `baseline red`.
  - `verify.setup runs in the worktree before verify`: a setup command that writes a marker file is seen by the test command.
  - `split queues chained child tasks and finishes the parent`: 3 parts give 3 queued children, child 2 `dependsOn` child 1, parent `done`.
  - `a deleted test listed in plan.testChanges passes the tamper check; an unlisted one still blocks`.
  - `a stub that edits a test file to pass is blocked by the tamper check`: builder action deletes `tests/x.test.mjs`; review stage fails with a tamper message; task ends `blocked` or after fix rounds, never `done`.
  - `verify pass without evidence is treated as fail`.
  - `never-passing verify ends blocked after exactly maxFixRounds fix rounds`: stub call counter shows 2 build-fix calls, then `blocked`.
  - `builder prompt never contains holdout text`: a distinctive string in the holdout file is absent from every prompt the stub received (the stub logs prompts).
  - `bad JSON from a stage fails loudly`: after the retry the task is `blocked` with reason `agent_invalid_output`, not `done`.
  - `gates.spec true stops after spec with awaiting approval`.
  - `merge conflict blocks and records a breaker failure`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** the stage functions and the five prompts. Prompts state the role, the output schema in words, what the agent may not do (edit tests to pass, read `.factory/`, push), and require evidence for every verifier pass. Stage code builds the prompt from files; it does not put task text in any argument list.
- [ ] **Step 4: Run.** Expected: PASS.

### Task 8: Run loop, CLI, resume

**Files:**
- Create: `scripts/lib/run.mjs`, `scripts/factory.mjs`, `tests/run.test.mjs`, `tests/cli.test.mjs`

**Interfaces:**
- Consumes: Tasks 1 to 7.
- Produces: `runQueue(repo: string, opts?: {taskId?: string}): Promise<{done: string[], blocked: string[], stoppedBy: 'empty'|'budget'|'breaker'|'task'}>`; `statusText(repo: string, taskId?: string): string`; `unblock(repo: string, id: string): void`; `clearBreaker(repo: string): void`; `approve(repo: string, id: string): void` (sets the gate named in the task's `awaiting approval: <gate>` reason to true and re-queues it); CLI `node factory.mjs <init|add|run|status|unblock|approve|log> [args]` (`unblock --breaker` clears the breaker), exit code 0 on success, 1 on a factory error (message on stderr), 2 on bad usage. `add` accepts `"<idea>"` or `-f <file>`; text arrives as separate argv entries, never through a shell.

- [ ] **Step 1: Write failing tests**
  - `runQueue works the queue in id order and reports done and blocked`.
  - `a blocked task does not halt the queue; its dependant is blocked with "depends on <id>" and an independent later task still runs`.
  - `approve releases a task waiting at a gate and the next run finishes it`; `unblock --breaker lets a paused queue run again`.
  - `runQueue takes the lock and releases it, also after an error`.
  - `resume after a kill`: start `runQueue` in a child process with a stub that hangs at build, kill the child, run again with a normal stub; the analyse and spec stages are not re-run (stub counters), and the task ends `done`.
  - `runQueue stops at the run cap and says budget`, `stops when the breaker is tripped` and says `breaker`.
  - `run refuses when the rails check fails after a stage` (a stub that runs `git remote add x y` in the user's repo): `runQueue` throws `code === 'rails'`.
  - `status text lists each task with stage, cost and the reason when blocked`.
  - `cli add stores awkward text intact` (Review Focus 2), `cli add -f` reads a file, `cli run on a dirty tree exits 1` with a message naming the dirty tree (Review Focus 3), `cli with no command exits 2`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** `runQueue` snapshots rails before and after each task. A task found `running` at start (crashed run) restarts its current stage from scratch, and finished stages are skipped using the artifact files plus `state.stage`.
- [ ] **Step 4: Run** `node --test tests/`. Expected: all tests across Tasks 1 to 8 PASS.

### Task 9: Skill, repo wiring and the real smoke run

**Files:**
- Create: `SKILL.md`, `references/design.md`
- Modify: `.claude-plugin/plugin.json`, `README.md`, `CATEGORIES.md` (first residents), `.github/workflows/check.yml`

- [ ] **Step 1:** Write `SKILL.md` (frontmatter with `metadata.category: software-factory` and tags; under 120 lines): when to use, the six commands, what the factory refuses, how to read `status`, where state lives, the risks from the spec. It tells the agent to run the script and never to improvise stages. `references/design.md` is the spec's rationale in short form with sources.
- [ ] **Step 2:** Add the skill to `plugin.json` skills, a README table row, the `factory-run` first-resident entry in `CATEGORIES.md`, and a CI step `node --test skills/software-factory/factory-run/tests/` after the existing check.
- [ ] **Step 3: Run** `node scripts/check-skills.mjs` and `claude plugin validate .` from the repo root. Expected: `OK` and a passing validation.
- [ ] **Step 4: Ask the owner to approve a spend cap, then run one real smoke test.** Create a tiny sample project in a temp folder (a command-line word counter with an `npm test` script), run `factory init`, `factory add "<a small feature>"`, `factory run` with `runUsd` set to the approved cap. Expected: the task is `done`, `factory/integration` has the commits, the verify commands pass, `status` shows the cost, and the user's branch is untouched. If a documented-but-unconfirmed behaviour differs (JSON fields, permission denials, hooks loading), fix the adapter and add a test for it.
- [ ] **Step 5:** Dispatch a fresh reviewer on the whole branch diff (against the spec, with the Review Focus list). Fix what is real; report what is not.

---

## Addendum (2026-12-04): the PR step

Spec: the section "Update: PR step and model slot" in the design doc (approved by the owner). Same constraints as above, plus: no real GitHub call and no `claude` call in any test; tests use a local bare git repo as the remote and a stub `gh` executable; secrets used in tests are assembled at runtime so no real-looking token is in the repo; a finding or message never repeats a matched secret.

### Task 10: ship config, owner check, secret scan, PR body
- Files: `templates/factory.json` (add `ship`), `scripts/lib/config.mjs` (validate it), create `scripts/lib/ship.mjs` (`parseOwner(url)`, `secretScan(patch)`, `buildPrBody(repo, id)`), `tests/ship-unit.test.mjs`, and a case in `tests/config.test.mjs`.
- Pinned: `ship` defaults `{enabled:false, remote:"origin", base:null, draft:true, expectOwner:null, secretScan:true, ghCommand:"gh"}`; `ghCommand` may be a string or an array. `parseOwner` handles scp-style, https and ssh:// GitHub URLs and returns null for local paths. `secretScan` looks only at added lines and returns `{file, line, kind}` without the matched text. `buildPrBody` shows hidden checks by title only, never their scenario text, and stays under 60,000 characters.

### Task 11: the ship stage
- Files: `scripts/lib/stages.mjs` (integrate hands over to `ship` when enabled; new `ship` stage), `tests/stub-gh.mjs`, `tests/ship.test.mjs`, helpers for a bare remote.
- Pinned: preconditions (remote exists, owner matches `expectOwner`, `gh` signed in, base known, remote branch absent or identical, secret scan clean, the task changed something) block with `ship failed: <reason>` before any push; push uses one explicit refspec `factory/<id>`; the PR is `--draft` unless configured otherwise; a retry reuses an existing PR; state gets `prUrl` and `ship {account, remote}`.

### Task 12: command, status, docs
- Files: `scripts/factory.mjs` and `scripts/lib/run.mjs` (`ship <id>`, PR URL in status, a note per shipped task), `SKILL.md`, `README.md`, tests in `tests/run.test.mjs` and `tests/cli.test.mjs`.
