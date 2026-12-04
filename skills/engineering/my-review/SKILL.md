---
name: my-review
description: Use when reviewing a GitHub PR (number or link) or the local branch diff against origin/main, especially AI-generated frontend changes, or when the user runs /my-review.
argument-hint: "[PR number | PR link] [--basic | --standard | --deep]"
metadata:
  category: engineering
  tags: "code-review, pull-requests, testing"
---

# my-review

Risk-based review that proves its findings. Depth follows blast radius, every finding carries evidence, and the result is delivered to the user, never posted.

`scripts/`, `prompts/`, and `references/` sit next to this file; below, `$SKILL` is that directory. Run scripts through their interpreter. Read a reference file only when a step points to it.

## Hard rules

- Never commit, push, stage, or post to GitHub (comments, reviews, approvals). Output goes to chat and the review file only.
- Edit source or tests only inside scratch worktrees, and discard every edit. Never touch the user's working tree or index.
- No style, naming, or formatting findings. Linters own them.
- Report a finding only with evidence. Anything else goes under "Couldn't verify".
- Reviewers never see the conversation that produced the code. C never learns which reviewer produced a finding.

Violating the letter of these rules is violating their spirit.

## Tiers

| Tier | Flag | Agents (all fresh) | Turn budget |
|---|---|---|---|
| Basic (default) | `--basic` | A reviews; findings reach you unvalidated | A 10 |
| Standard | `--standard` | A reviews, C validates | A 10, C 12 |
| Deep | `--deep` | A and B review in parallel with the same prompt, C validates | A and B 10, C 12 |

Basic keeps every evidence rule. The report says "unvalidated", and `findings.py check` verifies each cited location.

## Workflow

1. **Input.** No argument = local mode (merge-base of `origin/main` and HEAD through the working tree). A PR number or link = PR mode. A depth flag picks the tier; without one it is Basic.
2. **Trust gate** (PR mode). `python3 -I $SKILL/scripts/pr_meta.py <pr> <tmp.json>` prints TRUST. On `ask` (fork, author not an owner, member, or collaborator, or the diff touches package.json, a lockfile, `.npmrc`, `.yarnrc*`, or CI config), ask once via AskUserQuestion: "Run it (install, Storybook, tests)" / "Static review only". Static-only means `--static` in step 6: no install, no probes, no mutations.
3. **Intent.** Ticket (Jira key in branch name, PR title, or PR body) → PR description as "author claims, unverified" → commit messages → tests as a cross-check only. Ask via AskUserQuestion whenever intent is unclear. Record confidence: High / Medium / Low.
4. **Triage.** Read `REVIEW_CONTEXT.md` and `CLAUDE.md` if present. Label each changed file trunk / integration / leaf; without `REVIEW_CONTEXT.md`, infer from the import graph and dependent counts and mark it "inferred". Answer: what must not change, impact if wrong, rollback or gating. List proof present versus missing.
5. **Escalate.** Default is Basic. If triage finds trunk or integration code touched, no feature gate, suspicious or missing tests, or several areas with no proof, ask once via AskUserQuestion: Standard (recommended) / Deep / Stay basic. No question when a depth flag was passed.
6. **Setup.** `bash $SKILL/scripts/prep.sh create <local|pr:N> "<a | a c | a b c>" [--static]`: Basic `a`, Standard `a c`, Deep `a b c`. It prints ROOT, NAME, DIFF, WT_<X>, PORT_<X>.
7. **Review.** Fill every `{{SLOT}}` in [prompts/reviewer.md](prompts/reviewer.md) and dispatch with the Agent tool: one reviewer, or two in parallel for Deep. Each writes `$ROOT/out/A.json` (or `B.json`) and replies in two lines.
8. **Check.** `python3 -I $SKILL/scripts/findings.py check $ROOT/out/A.json <WT_A>` (and B). Then `combine $ROOT/out/merged.json $ROOT/out/A.json [$ROOT/out/B.json] [--dups dups.json]`. For Deep, compare A's and B's findings and write `dups.json` as pairs of ids for the same issue, such as `[["A-F1","B-F3"]]`.
9. **Validate** (Standard, Deep). `findings.py strip merged.json c_input.json`, fill [prompts/validator.md](prompts/validator.md), dispatch C. It writes `$ROOT/out/C.json`.
10. **Finalize.** `findings.py apply merged.json final.json [C.json]`, then `findings.py digest final.json`. A finding with a check warning keeps a "Check:" line in the report; remove it from `final.json` only if you can see it is wrong.
11. **Report.** Write `$ROOT/out/meta.json` (fields in the docstring of `render_report.py`), then `python3 -I $SKILL/scripts/render_report.py meta.json final.json my-review/<NAME>.md`. Run `bash $SKILL/scripts/cleanup.sh $ROOT <NAME>` only after the report file exists, or when you abandon the run; it deletes `$ROOT`, including every agent's JSON, so never chain it after a step that might fail.

Rules for evidence, severity, and finding types: [references/finding-rules.md](references/finding-rules.md). Test checklist and mutation probes: [references/test-checklist.md](references/test-checklist.md). Report format: [references/report-template.md](references/report-template.md).

## Output

- File: `my-review/<NAME>.md` at the root of the checkout where the skill was invoked, also in PR mode. Created untracked; never stage it.
- Chat: verdict, counts per severity, file path. At most 8 lines and shorter than the diff. End with a reminder to delete the file after reading.

## Red flags: stop

- About to run `gh pr review`, `gh pr comment`, `git commit`, `git push`, or `git add`.
- About to edit a file outside a scratch worktree.
- About to list a finding whose only evidence is "looks wrong".
- About to give C a reviewer's reasoning, or tell C who found what.
- About to pass the author's transcript to a reviewer, or the PR description as fact.
