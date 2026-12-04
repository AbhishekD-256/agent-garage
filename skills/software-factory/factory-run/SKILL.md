---
name: factory-run
description: Run a software factory on this machine that takes a plain-language task, or a spec file, through analysis, spec, build, independent verification and review, and merges the result onto a local branch (factory/integration) with no human step in between. Optionally it then opens a draft pull request for the user to review and merge. Work happens in git worktrees; the model is called through the claude CLI. Agents never push; only the script's ship stage can, and only when the user turned it on. It never merges, never touches the checked-out branch, and stops at spend and retry limits. Use when the user says "run the factory", "factory-run", "build this with the software factory", "take this idea to merged code", "build this unattended", or wants a task built and checked end to end while they are away. Not for small edits you can just make, and not for a task that needs the user's decisions along the way.
metadata:
  category: software-factory
  tags: "factory, orchestration, local, autonomous, spec-driven"
---

# factory-run

A local software factory. A Node script runs a fixed pipeline; each stage is a fresh `claude -p` call with its own context, working in a git worktree outside the project. The script, not a model, decides what runs next, enforces the budget, and checks the work.

```
baseline -> analyse -> spec -> build -> verify -> review -> (fix, up to 2 rounds) -> integrate -> ship (optional)
```

The script is `scripts/factory.mjs`, next to this file. Run it with `node` from the root of the project. Needs Node 22+, git, and the `claude` CLI signed in.

## How to use it for the user

1. **Check the project is ready.** Work tree clean, on a branch (not detached). If not, tell the user; the factory refuses to start otherwise.
2. **`node <skill-dir>/scripts/factory.mjs init`.** It creates `.factory/`, a branch `factory/integration`, and detects the test, lint and build commands. Read `.factory/factory.json` and show the user the detected `verify` commands. A project with no test command is fine only if it is new: the spec stage proposes one. Ask before editing the config.
3. **`add "<idea>"`** (or `add -f spec.md` for a spec the user wrote). One task per call. A big idea may be split by the analyst into ordered child tasks.
4. **Tell the user what a run costs before starting it.** It spends real model usage. Defaults: US$2 per agent call, US$8 per task, US$25 per run (`limits` in `factory.json`). Get a yes on those numbers, or the numbers they want.
5. **`run`.** It works the queue until empty, blocked, out of budget, or the circuit breaker trips. Long runs: start it in the background and check `status`.
6. **`status`** shows each task's stage, cost and, if blocked, why. Report that to the user plainly.
7. **Merging is the user's call.** Finished work sits on `factory/integration`, or, with `ship.enabled`, in a draft PR. Do not merge it or mark a PR ready unless they ask.

**Pull requests.** `ship` is off by default. To turn it on, ask the user first, then set `ship.enabled` in `factory.json`. For a company project also set `ship.expectOwner` to the GitHub org, and `ship.expectAccount` to the `gh` login that should be used. Before anything is pushed the script checks every URL the remote fetches from and pushes to against `expectOwner` and `expectHost` (default `github.com`), checks the `gh` login against `expectAccount`, and prints which account and repository it will use. It then scans every commit the push would send, and the PR text, for secrets. It pushes only `factory/<task-id>`, never forced, with no tags, submodules or pre-push hooks, and pins `gh` to the remote's repository. The PR is a draft by default, with the evidence in its description. If the user later sets `ship.enabled` back to false, tasks waiting at ship finish locally and nothing is pushed.

Other commands: `unblock <id>` (re-queue a blocked task after something changed), `unblock --breaker`, `approve <id>` (for tasks waiting at a gate), `ship <id>` (open the PR for a task that finished while ship was off), `log <id>`.

## Rules for you

- Do not improvise stages or call `claude` yourself instead of the script. The value is the fixed, checked pipeline.
- Do not edit files under `.factory/` except `factory.json` (with the user's ok) and a task's `task.md` while it is blocked.
- Never read `.factory/holdout/`. Those hidden scenarios only work if the builder side never sees them, and you are on the builder side.
- A blocked task is a result, not a failure to hide. Report the reason; do not retry in a loop.
- If the script reports `rails`, stop and tell the user: git remotes changed. If `run` prints a `note:` that their branch moved or their working tree changed, pass it on: it is usually their own work, but an agent straying outside its worktree would look the same.

## What blocked means

| Reason starts with | What happened | What to do |
|---|---|---|
| `baseline red` | The project's own checks fail before the factory touched anything | Fix the project, then `unblock` |
| `needs-info` / `reject` | The analyst needs a decision or refused | Answer in `task.md`, then `unblock` |
| `spec check failed` | The spec was malformed twice | Rewrite the task more clearly, `unblock` |
| `fix rounds exhausted` | Verify or review still failed after 2 fixes | Read `.factory/tasks/<id>/verify.json` and `review.json`; decide |
| `merge conflict` / `integration verify failed` | It passed alone but not merged with newer work | Look at `factory/integration`; counts toward the circuit breaker |
| `awaiting approval` | A gate is on in `factory.json` | `approve <id>` |
| `task budget reached` | The task hit its spend cap | Raise `limits.taskUsd` if worthwhile, `unblock` |
| `depends on <id>` | A task before it in a split is blocked | Unblock that one first |
| `ship failed` | A check before the push failed (wrong owner, `gh` signed out, possible secret, branch already on the remote, no changes) or `gh pr create` failed | Read the reason, fix the cause, `unblock <id>`; the code is safe on the local branch |

## What it will not do

- Agents never push, never run `gh`, never touch remotes, and have no web tools. Only the `ship` stage pushes: one branch, `factory/<task-id>`, to the configured remote, never forced, and only when `ship.enabled` is true.
- Never merge or approve a PR, deploy, or switch the checked-out branch.
- Never let a builder delete or weaken tests, change lint, test or CI config, or rewrite the test script; a script checks every diff, and an independent reviewer reads it.
- Never report a scenario as verified without a command and output behind it.
- No servers, ports or browser UIs in v1: it verifies command-line tools, libraries and test suites.

## Honest limits

- **Run twice against the real model, both passed first time.** On a throwaway word-counter project, every stage on sonnet: a small task (a `--lines` option) and a harder one (multiple files with totals, standard input, read errors with exit codes, and Unicode-aware `--chars` where a family emoji counts as one). Baseline, analyse, spec, build, verify (the project's tests plus a verifier that ran each check and showed its output), review and integrate all ran for real. Both finished with no fix rounds, 22 of 22 checks passing on the harder one, and the merged code behaved correctly on my own adversarial cases. Estimated usage was about $0.86 for both. Not yet exercised with a real model: a fix round, a blocked task, the budget caps, resume after a kill, gates, and the PR step, because the model got both tasks right. Those paths are covered by the scripted tests (180+) and the PR step by a local git repository and a stand-in for `gh`; it has never opened a real GitHub PR. Treat early runs on real projects as trials.
- The checks are the only safety net. Tests written by the same model family can pass while being wrong; hidden scenarios, an independent verifier and the integration branch reduce that, not remove it.
- The tool allow-lists are a seatbelt, not a sandbox. A permitted `npm test` runs whatever the project's scripts run. Use a container for code you do not trust.
- Hidden scenarios are hidden by convention: they are kept out of every prompt but the verifier's, and the Read, Edit and Write tools are denied for `.factory/`. A shell command can still read the file, so a determined agent could look for them.
- The secret scan knows common key and token formats (not short passwords) and looks at everything the push would send plus the PR text. A PR goes out under whichever `gh` account is active; `ship.expectOwner` and `ship.expectAccount` are the guards, and they only work when you set them. Pre-push hooks are skipped, as commit hooks are.
- The `gh` calls (a JSON field name used to filter PRs by owner, and `--repo` pinning) are checked only against a stand-in for `gh`; the first real PR will confirm them.
- Cost figures come from the CLI's own report and are estimates. On a plan login they measure use of the plan allowance, not money.

State lives in `.factory/` (excluded from git through `.git/info/exclude`), worktrees in `<project>.factory-worktrees/`. Rationale and sources: `references/design.md`.
