# Why factory-run is built this way

A short version of the design, with the sources it rests on. The longer spec is in the repository at `docs/superpowers/specs/2026-12-04-software-factory-design.md`.

## What others converged on, and what this copies

| Pattern | Source |
|---|---|
| Code owns the workflow; each agent is a bounded stage with fresh context | open-factory, the Ralph loop, the disler factory in the curated list |
| State lives in files and git, not in chat (progress file, feature list, plan file) | Anthropic's long-running-harness post, Huntley's Ralph post |
| Builders and checkers are separate; hidden scenarios; no agent may weaken its own checks | open-factory, StrongDM (second-hand) |
| Verification, not generation, is the bottleneck; autonomy is set per loop | Osmani, "Software Factories, Light and Dark" |
| Validate every handoff against a schema; unvalidated handoffs failed silently | three practitioner postmortems on dev.to |
| Cap fix loops, then stop and tell a person | open-factory (two rounds) |
| Heavy process on small work is a net loss | Böckeler on spec-kit and Kiro |

None of the factories read was fully local: all needed GitHub, a hosted tracker, or both. The task-folder state model and the local integration branch here are new work.

## Decisions

- **Local pipeline, Claude as the model.** The model call goes through the `claude` CLI behind one adapter (`scripts/lib/agent.mjs`). `agent.command` in the config swaps in any executable with the same inputs; the tests use a scripted stub, so the whole pipeline runs with no model calls.
- **Dark by default, gates available.** `gates.spec` and `gates.merge` pause a task for `factory approve`.
- **Merges go to `factory/integration`, never the checked-out branch.** A rail, not a gate.
- **The PR step is the only thing that leaves the machine, and it is opt-in.** The script (never an agent) pushes one branch and opens a draft PR after a secret scan and owner check. It never merges. This matches how GitHub's Copilot coding agent ends: a draft PR it cannot approve or merge itself.
- **The model is one swappable slot.** The default is the user's Claude plan through the `claude` CLI; `agent.command` takes any engine that speaks the same JSON, such as a local model later.
- **Tamper policy.** A deleted test, an added skip marker, a net loss of assertions, any change to CI or `.factory`, or a changed lint/test config or verify script is a blocker. A deleted test is allowed only when the spec lists it under `plan.testChanges`.
- **Absolute green baseline.** The project's own checks run before any agent. A red project blocks early and cheaply.
- **No servers or browsers in v1.** Verification runs commands with a timeout and does no process management.

## Failure modes it is built against

Silent success on bad output (schema-checked results, loud failure after one retry), agents rewriting tests to pass (script tamper check plus a reviewer who sees only spec and diff), runaway cost (per-call, per-task and per-run caps, fix-round cap), two agents on one file (one worktree per task), lost progress (resume from `state.json`, finished stages not redone), and a bad merge streak (circuit breaker).

## Sources

- Huntley, Ralph: https://ghuntley.com/ralph/
- Anthropic, effective harnesses for long-running agents: https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents
- Osmani, Software Factories, Light and Dark: https://addyosmani.com/blog/software-factories/
- Böckeler, spec-driven development tools: https://www.martinfowler.com/articles/exploring-gen-ai/sdd-3-tools.html
- open-factory: https://github.com/ludmal/open-factory and https://www.ludmal.com/blog/software-factory-for-coding-agents
- Willison on StrongDM's factory: https://simonwillison.net/2026/Feb/7/software-factory
- Curated list: https://github.com/varun1505/awesome-software-factories
- Postmortems: https://dev.to/agentkit/i-broke-my-multi-agent-pipeline-on-purpose-all-3-failures-were-silent-13nd , https://dev.to/yureki_lab/5-mistakes-i-made-designing-my-first-claude-code-sub-agent-pipeline-1f3h , https://dev.to/seakai/the-3-failure-modes-we-hit-running-21-ai-agents-on-one-codebase-p09
