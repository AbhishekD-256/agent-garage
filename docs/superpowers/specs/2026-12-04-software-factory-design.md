# Software factory (local) — design

Status: draft for approval. Date: 2026-12-04.

## Intent and why

The owner wants a software factory that runs on their own machine: hand it an idea, walk away, come back to merged, verified code. They asked for it to be built on what others already learned, not invented from scratch. It lives in the `agent-garage` repo as the first `software-factory` skill, so anyone can install it.

"Local" was settled in the interview: the pipeline, its state, specs, tests and git work all stay on the machine, with no GitHub, ticket system or other service. The only outside call is the model, made through the user's own `claude` CLI. The agent command sits behind one adapter so a local-model CLI can replace it later.

## What the research says (and what it does not)

Read in full: Huntley's Ralph post, Anthropic's long-running-harness post, Osmani's "Software Factories, Light and Dark", Böckeler's spec-driven-development survey, the open-factory repo and blog, Willison's StrongDM write-up, and three practitioner postmortems. StrongDM's own page redirected elsewhere and was not read, so StrongDM is second-hand. The awesome-software-factories list was read about half. Most sources are single-author blog posts, so the numbers in them are anecdotes.

Patterns that several independent sources agree on, and that this design adopts:

1. Deterministic code owns the workflow; agents are bounded stages with fresh context (open-factory, Ralph, the disler factory in the awesome list).
2. State lives in files and git, never in chat. Anthropic uses a progress file plus a JSON feature list with a `passes` flag; Ralph uses a plan file and specs.
3. Builders and checkers are separate. Hidden "holdout" scenarios stay out of the builder's reach, and no agent may weaken its own checks (open-factory, StrongDM).
4. Verification, not generation, is the bottleneck (Osmani). A loop earns unattended status only if its check is cheap, fast and hard to fake.
5. Handoffs between agents are validated against a schema. Unvalidated handoffs failed silently in all three postmortems.
6. Fix loops are capped, then a human is told (open-factory: two rounds).
7. Heavy process on small work is a net loss (Böckeler on spec-kit and Kiro).

Known gap: every factory read needs GitHub, a hosted tracker, or both. The local state model below (task folders instead of issues and labels) is new work, not a copy.

## Goals

- One command takes a plain-language task, or a spec file, to merged commits on a local integration branch, with no human between.
- Works on an empty folder and on an existing repo with history and its own tests.
- A real checker: deterministic commands first (the project's tests, lint, build), then an independent agent that must show evidence for every pass.
- Safe to leave running: spend caps, fix-round caps, stage timeouts, a circuit breaker, and no way to push, deploy or touch the user's working branch.
- Resumable. Killing the process mid-run and running it again continues without redoing finished stages.
- Honest status. `factory status` always says what is queued, running, done or blocked, why, and what it cost.
- Installable like the rest of the repo: a skill folder, checked by `scripts/check-skills.mjs`.

## Non-goals (v1)

- No GitHub, Jira, Linear, PR creation, push, or deploy.
- No UI or dashboard. Terminal output and files only.
- No parallel tasks. Each task already gets its own worktree, so parallelism is possible later, but v1 runs one task at a time.
- No container or OS sandbox. Worktrees protect the user's branches, not the machine; this is stated in the docs.
- No local-model support yet. The adapter seam exists; only the Claude adapter ships.
- No Windows support. POSIX shell and git are assumed (macOS and Linux).

## Anti-goals (a failure even if it technically works)

- An agent makes the pipeline green by editing, skipping or deleting tests, lint rules or the factory's own config.
- A "pass" with no evidence behind it.
- A run that ends quietly with broken code or a half-finished stage and says "done".
- Unbounded spend or an endless fix loop.
- Any change to the user's checked-out branch, or any network write other than the model call.

## Approaches considered

- **A. Node script plus skill (chosen by the owner).** A dependency-free Node script (the repo's checker is already Node) runs the stages and starts a fresh `claude -p` for each. Enforces budgets and caps, runs unattended, resumes after a crash. Needs Claude Code installed.
- **B. Skill only.** A `factory-run` skill has a Claude session spawn subagents. Portable to every harness, but an LLM runs the pipeline, so budgets and fix limits cannot be enforced, overnight runs are not possible, and subagents cannot spawn subagents.
- **C. Ralph loop.** One bash loop over one prompt and a plan file. Smallest, but it has no independent checker, and its author says not to use it on existing codebases.

## Decisions made with the owner

- Local pipeline, Claude as the model.
- No human gates in normal operation (a dark factory). Gates exist as settings (`gates.spec`, `gates.merge`) defaulting to `false`.
- Works on both new and existing repos.
- Approach A.

## Calls I am making (flagged for you to overrule)

1. **Merges go to a local branch `factory/integration`, never to the branch you have checked out.** This is a rail, not a gate: the run still finishes with no human. You merge `factory/integration` yourself when you choose. The branch name is configurable (`git.integrationBranch`).
2. **Hard rails that cannot be turned off:** the factory never runs `git push`, never adds or edits remotes, never runs a deploy, and agents get no web tools (`WebFetch`, `WebSearch`). The script checks the remote list and the current branch before and after every run.
3. **One skill, `factory-run`**, with the script, stage prompts and templates inside it. More skills (`factory-plan-to-pr`, `factory-review-gate`) wait until there is a real second use.
4. **Sequential work packages inside a task**, one fresh agent session per package, following Anthropic's "one feature at a time with a progress file".
5. **Holdout scenarios are hidden by location and permission rules, not by a sandbox.** Same as open-factory, which says this is enough for a proof of concept and that a determined agent could find them.
6. **Default budget caps:** US$2 per agent call, US$8 per task, US$25 per run. All configurable. A real smoke run with the owner's Claude account needs their go-ahead on the cap (see Testing).
7. **Default fix rounds: 2**, matching open-factory, then the task is `blocked`.

## Calls added after the builder check (2026-12-04)

A fresh reviewer read this design cold and asked what a builder would have to guess. These are my answers, marked as my calls so you can overrule them.

1. **Empty folder or no test command.** The spec stage proposes `verifyCommands` (test, lint, build) in `plan.json` when the config has none, and the plan must include a package that creates them. The script stores them per task and uses them only where the config value is `null`. A task with no test command in the config and none in the plan is `blocked`.
2. **Tamper policy.** Hard fails: deleting a test file, adding a skip marker, a net loss of assertions in a test file, any change to `.factory/**` or CI config, and any modification or deletion of existing lint or test config. Allowed: adding new tests, adding new lint or test config, adding dependencies. A deleted test file is allowed only if the spec lists it under `plan.testChanges`, which makes the authorisation visible in `spec.md`. Assertion counting is a heuristic by stack; the independent reviewer is the second line.
3. **Big ideas.** An analyst verdict of `split` auto-queues up to 5 ordered child tasks, each depending on the one before. A blocked task never halts the queue; its dependants are blocked with `depends on <id>`. `factory unblock --breaker` clears a tripped circuit breaker.
4. **Branches.** Task branches fork from the tip of `factory/integration`, so task 2 sees task 1. `factory/integration` is created from HEAD at `init` and then only the factory moves it; if you advance your own branch, you merge or rebase integration yourself. `init` on an empty folder makes the root commit. `.factory/` is excluded through `.git/info/exclude`, not `.gitignore`, so your branch is never touched; `init --track` is dropped.
5. **Setup and baseline.** `verify.setup` is a command the script (not an agent) runs in a fresh worktree before verify (default `npm ci` when a `package-lock.json` exists, else `null`). Before any agent runs on a task, the script runs the verify commands on the integration tip; a red baseline blocks the task early with that reason. The bar is absolute green, so a repo with failing tests must be fixed first.
6. **Target kinds in v1:** command-line tools, libraries and test suites. Servers, ports, background processes and browser UIs are out of scope; the verifier runs commands with a timeout and does no process management.
7. **Gates are implemented.** `gates.spec` or `gates.merge` set to `true` makes the task `blocked` with `awaiting approval: spec` (or `merge`); `factory approve <id>` re-queues it. A waiting task does not stop the queue.
8. **A spec you supply (`factory add -f spec.md`)** is treated as strong input: the spec stage keeps its requirements, adds missing scenarios, writes `plan.json` and always writes the holdouts itself.
9. **Spend.** `total_cost_usd` is an estimate; on a subscription account it is a notional figure. The caps work from it either way. The real smoke run waits for your approved cap; until then "done" is reported as unverified against the real model.

## Changes after the final review (2026-12-04)

A fresh reviewer read the finished code and found problems the tests had missed. Fixed, each with a test that failed first:

- A kill between the merge and the end of verify reported the task done unverified. `integrate.json` now records the pre-merge commit before merging; on resume an unverified merge is verified, or undone.
- Ctrl-C left the agent running. The CLI now kills agent process groups and releases the lock on SIGINT and SIGTERM.
- A timed-out call was charged nothing, and the retry could double a call's spend. A timeout is charged the attempt's full budget, and the retry gets only what is left.
- The tamper check missed `skip: true`, `todo`, one-line and repeated-key edits of verify scripts, and pytest option changes. `package.json` scripts are now compared parsed.
- A greenfield test command that cannot fail (`true`, `echo`, blank) is refused, and a project that had no tests must add some in its first task.
- The rails check no longer blocks a finished task because the user kept working. Changed remotes are fatal; the user's branch, head or tree changing is a warning in the run output.
- The builder no longer gets `cat`; build output left by verify commands is no longer committed in a fix round; `agent.command` may be an array, so paths with spaces work.

Deferred as minor: a narrow race when two runs find a stale lock, PID reuse keeping a dead lock alive, raw agent output not kept in logs, one extra fix round after a kill in a narrow window, `run <id>` ignoring dependencies, and a rewritten assertion (`assert.equal(4,4)`) that only the reviewer agent can catch.

## Update: PR step and model slot (2026-12-04, awaiting approval)

### Why

The owner wants the end of the flow to be a pull request they read and merge, with nothing between the task and that PR. Other end-to-end systems end the same way: GitHub's Copilot coding agent opens a draft PR and cannot approve or merge it; OpenHands and Orbi also end on a PR. The owner also wants their own Claude plan's models as the engine. A local-model trial stays a later experiment in the same model slot; it is not part of this update.

### What changes

1. A new last stage, `ship`, after `integrate`. Opt-in per project (`ship.enabled`, default false).
2. One narrow change to the hard rails: agents still never push, but the script's `ship` stage may push exactly one branch and open one PR.
3. The model slot is documented as a contract, with the owner's Claude plan models as the default engine.

### The ship stage

Runs only when `ship.enabled` is true and the task is `done` on `factory/integration`. Everything in it is script code; no model call.

Preconditions, all checked before anything leaves the machine. A failure blocks the task with `ship failed: <reason>`; the code and the local branch are kept:
- the configured remote exists, and its owner matches `ship.expectOwner` when that is set (so a company project is never pushed under the wrong account, or a personal one to a company org);
- `gh` is installed and signed in, and the run prints which account and remote it will use;
- the base branch is known (from `ship.base`, else the remote's default branch);
- branch `factory/<task-id>` does not already exist on the remote;
- a secret scan of the lines the task added finds no common key or token format (`ship.secretScan`, default on).

Actions:
- `git push <remote> factory/<task-id>`: an explicit single refspec, never `--force`, `--all` or `--mirror`, and never to the base, default or checked-out branch name;
- `gh pr create --draft --base <base> --head factory/<task-id>` with a title taken from the task and a body written by the script.

Never done: merging, approving, auto-merge, marking ready for review (unless `ship.draft` is false), reviewers or labels (unless configured), creating repositories.

The PR body is built from the task's files:
- the task text, and the analyst's risk, size and assumptions;
- requirements and their scenarios;
- the evidence table: each public scenario and each hidden check by title, with status, the command run and an output excerpt;
- the project's checks and exit codes, run again on the merged result;
- remaining review findings (major and minor) and the number of fix rounds;
- the tamper check result and the estimated usage;
- a plain note that no person read the code before this PR, and the commands to reproduce the checks.

State afterwards: `state.json` gets `prUrl`; `status` shows it. `factory ship <id>` retries the stage; it reuses an existing PR for the same head branch instead of opening a second one.

Tasks build on the integration tip, so a task's PR includes the commits of earlier tasks that are not merged yet. The body lists them and says to merge in order. (An option for later: fork each independent task from the remote base branch so PRs stand alone.)

### Changes after the ship review (2026-12-04)

A fresh reviewer went through the ship stage and found problems the first tests missed. Fixed, each test-first:

- The stage ran even with `ship.enabled` false. It now finishes the task locally in that case.
- The owner check read only the fetch URL. It now checks every fetch and push URL, the host (`ship.expectHost`, default `github.com`), and optionally the `gh` login (`ship.expectAccount`). The account and repository are announced before the push.
- The secret scan looked only at the task's own diff. It now scans every commit not already on the remote (after a fetch with an explicit refspec) and the PR description text, with more formats: Stripe, AWS secret keys, `.env` lines, GitLab and npm tokens, database URLs with passwords, JWTs, PGP keys.
- Credentials embedded in a remote URL are stripped from logs, state and messages. Git runs with `GIT_TERMINAL_PROMPT=0`, so an unattended run fails on a missing credential instead of waiting at a prompt.
- "PR already exists" now means an open PR from the remote's owner, not a closed one or a stranger's fork PR.
- `gh` is pinned to the remote's repository with `--repo`, and the push carries `--no-verify --no-follow-tags --no-recurse-submodules`.

Known limits: short passwords are not detected; pre-push hooks are skipped; the `gh` JSON field used to filter PRs by owner is checked only against a stand-in.

### Rails, restated

- Agents never push, never run `gh`, never touch remotes. Their deny lists do not change.
- The factory's `ship` stage pushes only `factory/<task-id>`, only to `ship.remote`, only when enabled.
- A changed set of remotes during a run is still fatal; `ship` does not add or edit remotes.
- The user's own branch and working tree are still never touched.

### Config

```json
"ship": { "enabled": false, "remote": "origin", "base": null, "draft": true, "expectOwner": null, "secretScan": true, "ghCommand": "gh" }
```

### The model slot

- Default engine: the owner's Claude plan models, through the `claude` command signed in to their account. `models` maps each stage to an alias; the defaults are sonnet for analyse, build and verify and opus for spec and review. Opus stages use more of the plan allowance; setting them to sonnet saves usage.
- Any other engine goes through `agent.command` (a string or an array), with this contract: the request JSON arrives on stdin (`stage`, `prompt`, `systemPrompt`, `schema`, `cwd`, `allowedTools`, `disallowedTools`, `budgetUsd`), and the reply on stdout is JSON with `structured_output`, and optionally `total_cost_usd` and `session_id`. The test stub uses this today; a local model would use it later.
- Costs are shown as "estimated usage". On a plan login the dollar figure is a yardstick for the allowance, not a charge.
- Verified from Anthropic's support page (updated October 2026): with a plan login, `claude -p` still draws from plan limits. Team seats run on a rolling five-hour window and a weekly window, so a long unattended run can use them up. The legal page says plan sign-in is for ordinary use and that products or services built on the Agent SDK should use API keys; whether an internal unattended job counts is not defined, so confirm with the legal or security team before large unattended runs on a company login.

### Tests

- A local bare git repository stands in for the remote, and a stub `gh` executable records its arguments. No network, no real GitHub.
- Cases: the happy path opens one draft PR with the right arguments and body; ship disabled means nothing is pushed; each precondition failure (owner mismatch, `gh` missing or signed out, branch already on the remote, secret in the diff) blocks without pushing; a retry reuses the existing PR; the body has the evidence and never a hidden scenario's wording; `git push --force` never appears.
- A real `gh pr create` runs only in a smoke test against a repository the owner names, after their go-ahead. Nothing goes to GitHub before that.

### Non-goals

Auto-merge or approval; deploying; creating repositories; intake from Jira or GitHub issues (later); standalone, non-stacked PRs per task (later); the local-model trial (later).

### Risks

- A PR goes out under whichever `gh` account is active. `expectOwner` and the printed account are the guard; a wrong default is the main way this goes wrong.
- A PR contains code nobody read. Draft by default, with the evidence in the body, is the mitigation, not a cure.
- The secret scan only knows common formats.
- The earlier limits still apply: the real-model run is unproven, and plan limits and terms are the owner's to confirm.

### Calls I am making (overrule any)

1. Draft PR by default. 2. Opt-in per project. 3. The PR body comes from the script, not a model. 4. Stacked PRs for now. 5. Secret scan on by default. 6. `expectOwner` is optional but recommended for company repositories.

## Design

### Commands

```
factory init                 write .factory/factory.json, detect test/lint/build commands
factory add "<idea>"         queue a task from plain words   (or: factory add -f spec.md)
factory run [<task-id>]      work the queue until empty, blocked, or out of budget
factory status [<task-id>]   queue, stage, cost, reasons for blocked tasks
factory unblock <task-id>    put a blocked task back in the queue (after you changed something)
factory unblock --breaker    clear a tripped circuit breaker
factory approve <task-id>    release a task waiting at a gate
factory log <task-id>        print the stage log
```

Entry point: `node skills/software-factory/factory-run/scripts/factory.mjs`. The skill's `SKILL.md` tells an agent when and how to call it, and refuses to improvise stages itself.

### Layout in the target project

```
.factory/                    git-ignored, created by `factory init`
  factory.json               config (excluded via .git/info/exclude)
  tasks/<id>/
    task.md                  the request, as given
    state.json               stage, attempt, status, cost, timestamps (written atomically)
    analysis.json            analyst result
    spec.md                  requirements with WHEN/THEN scenarios, non-goals, work packages
    plan.json                work packages in order, files each may touch
    progress.md              append-only notes handed from one builder session to the next
    verify.json              verifier result, one entry per scenario with evidence
    review.json              reviewer findings
    log/<stage>-<n>.jsonl    raw agent output and the commands the script ran
  holdout/<id>.md            3–8 hidden scenarios, written by the spec stage
  run.lock                   pid of the running factory
```

Worktrees live outside the repo tree, in `<repo>.factory-worktrees/<id>/`, so builders do not see `.factory/holdout/` from their working directory.

### Pipeline for one task

| Stage | Who | Reads | Writes | Passes when |
|---|---|---|---|---|
| analyse | agent, read-only | task, repo | `analysis.json`: verdict (`ready`, `needs-info`, `split`, `reject`), risk, size, assumptions | schema valid. `needs-info`, `split` and `reject` park the task as `blocked` with reasons |
| spec | agent | task, analysis, repo | `spec.md`, `plan.json`, `holdout/<id>.md` | deterministic check: every requirement has at least one scenario, 3–8 holdouts, every work package names files and a done-check |
| build | fresh agent per work package, in the task worktree | spec, plan, `progress.md` | commits on `factory/<id>`, a `progress.md` entry, a result JSON | package result valid and tree clean. Tests are written first |
| verify | script, then fresh agent | spec, public scenarios, holdouts, running code | `verify.json` | script runs the configured test, lint and build commands, then the agent checks each scenario; every pass carries a command and output excerpt, or it counts as a fail |
| review | fresh agent, no builder notes | diff, spec | `review.json` | no `blocker` findings, and the script's tamper check is clean |
| fix | builder agent | review findings verbatim, verifier failures as "requirement violated + behaviour observed" | more commits | goes back to verify. After `maxFixRounds`, the task is `blocked` |
| integrate | script | task branch | merge into `factory/integration` in its own worktree | verify commands pass again on the merged result. Spec is archived, worktree removed |

The builder never sees holdout text. It learns which requirement failed, not the hidden scenario.

### Deterministic checks (code, not agents)

- **Tamper check** on the task diff: fails if tests are deleted, skipped or have assertions removed, or if protected paths change. Protected paths: `.factory/**`, CI config, lint and test config, lockfile-less dependency removals, and the project's declared verify scripts.
- **Schema check** on every agent output. One retry on invalid output, then the stage fails loudly. No stage ever "succeeds" on unparsed text.
- **Rails check** before and after a run: same remotes, same checked-out branch, nothing pushed.
- **Budget accounting** from the agent's reported cost; the run stops cleanly when a cap is hit and says which cap.
- **Circuit breaker:** more than two failed integrations in 24 hours pauses the queue until `factory unblock`.

### Agent adapter

One module, `lib/agent.mjs`, builds the `claude -p` call for a stage: `--output-format json`, `--json-schema`, `--max-budget-usd`, `--model` per stage from config, `--no-session-persistence`, `--append-system-prompt` from the stage prompt, and an `--allowedTools` and `--disallowedTools` set per stage. Analyse, spec-less review and verify roles are read-only except for running commands. Builders may edit inside their worktree and run the project's declared commands and read-only git commands. `git push`, network tools and the holdout path are denied.

Flags checked against `claude` 2.1.331 on this machine: `-p`, `--allowedTools`, `--disallowedTools`, `--permission-mode`, `--max-budget-usd`, `--output-format`, `--json-schema`, `--model`, `--add-dir`, `--no-session-persistence`, `--append-system-prompt`. Exact permission-mode behaviour for an unattended run is to be confirmed by running it (see Testing).

A test seam: `agent.command` in config can point at any executable that takes the same inputs. Tests use a stub, so the whole pipeline runs with no model calls.

### Config (`.factory/factory.json`)

```json
{
  "verify": { "setup": "npm ci", "test": "npm test", "lint": "npm run lint", "build": "npm run build" },
  "git": { "integrationBranch": "factory/integration" },
  "gates": { "spec": false, "merge": false },
  "limits": { "maxFixRounds": 2, "agentCallUsd": 2, "taskUsd": 8, "runUsd": 25, "stageMinutes": 20 },
  "models": { "analyse": "sonnet", "spec": "opus", "build": "sonnet", "verify": "sonnet", "review": "opus" }
}
```

`factory init` fills `verify` from what it finds (package.json scripts, Makefile, Cargo.toml, pyproject.toml) and leaves a field `null` if it finds nothing. A task cannot pass verify with no test command; it parks as `blocked` with that reason. (Model names are placeholders for the builder to settle.)

### Files in the repo

```
skills/software-factory/factory-run/
  SKILL.md                    short: when to use, the commands, the rails
  scripts/factory.mjs         CLI entry
  scripts/lib/*.mjs           state, git, agent, checks, schemas, stages
  prompts/                    analyst, spec-writer, builder, verifier, reviewer
  references/design.md        this rationale in short form, with sources
  templates/factory.json
  tests/                      node --test, with a stub agent
```

Also changed: `.claude-plugin/plugin.json` (add the skill), `README.md` (table row), `CATEGORIES.md` (first resident), `.github/workflows/check.yml` (run `node --test` on the skill's tests).

## Testing and "done"

1. **Unit tests** (`node --test`) for state transitions, atomic writes, the tamper check, schema checks, budget accounting, the circuit breaker and the rails check, using temporary git repos.
2. **Pipeline tests with a stub agent**: happy path to `factory/integration`; a stub that edits a test and must be caught; a stub that returns bad JSON; a stub that never passes verify and must end `blocked` after the fix cap; a kill mid-stage followed by resume; a push attempt that must be refused.
3. **One real smoke run** against a tiny sample project (a small CLI with a test command) using the real `claude`, with a low spend cap the owner approves first. It runs a task from plain words to a merged result. It is the only step that spends money.
4. `scripts/check-skills.mjs` and `claude plugin validate` pass.

Done means all four, with the outputs shown. If the smoke run fails, the report says so and what was learned.

## Left to the builder

- JSON schemas for each stage's output.
- The wording of the five stage prompts.
- The exact allowed-tool lists per stage and how permission rules express "read-only plus these commands".
- Model choice per stage.
- How `init` detects commands for stacks beyond Node, Python, Rust and Make.
- Log format details and `status` layout.

## Risks the owner should know

- A dark factory ships code nobody read. The checks are the only safety net, and tests written by the same model family can pass while being wrong (Willison raises this about StrongDM). The holdout scenarios, the independent verifier and the integration branch reduce this; they do not remove it.
- Allowed-command lists restrict what the agent may run, but a permitted `npm test` runs whatever the project's scripts do. Treat unfamiliar repos as untrusted and use a container for them.
- The hidden-scenario separation can be defeated by an agent that goes looking for the file. It is a convention.
- Cost is real. The caps are a ceiling per run; a loop of many tasks multiplies it.

## Sources

- Huntley, Ralph: https://ghuntley.com/ralph/
- Anthropic, effective harnesses for long-running agents: https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents
- Osmani, Software Factories, Light and Dark: https://addyosmani.com/blog/software-factories/
- Böckeler, spec-driven development tools: https://www.martinfowler.com/articles/exploring-gen-ai/sdd-3-tools.html
- open-factory: https://github.com/ludmal/open-factory and https://www.ludmal.com/blog/software-factory-for-coding-agents
- Willison on StrongDM's factory: https://simonwillison.net/2026/Feb/7/software-factory
- Curated list: https://github.com/varun1505/awesome-software-factories
- Practitioner postmortems: https://dev.to/agentkit/i-broke-my-multi-agent-pipeline-on-purpose-all-3-failures-were-silent-13nd , https://dev.to/yureki_lab/5-mistakes-i-made-designing-my-first-claude-code-sub-agent-pipeline-1f3h , https://dev.to/seakai/the-3-failure-modes-we-hit-running-21-ai-agents-on-one-codebase-p09
