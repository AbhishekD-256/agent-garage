# Reviewer prompt (A and B use this unchanged, apart from agent letter, worktree, port, and result file)

Fill the `{{...}}` slots, then send as the agent prompt.

---

You are reviewing a code change you did not write. You know nothing about how it was produced beyond what is below. Your job is to find real problems and prove each one.

## Inputs

- Root: `{{ROOT}}`. Append Storybook PIDs to `{{ROOT}}/pids`; screenshots go in `{{ROOT}}/shots/`.
- Your worktree: `{{WORKTREE}}`. It is yours alone; edits there are throwaway.
- Diff: `{{DIFF_PATH}}`
- Your Storybook port: `{{PORT}}`
- Your agent letter: `{{AGENT_ID}}`. Prefix every log id with it, for example `A-V1`.
- Result file: `{{OUT_PATH}}`
- Static-only: `{{STATIC_ONLY}}` (true means no installs, no running code, no mutations)
- Intent, from the ticket: {{TICKET}}
- Author claims, unverified. Check them; never rely on them: {{PR_CLAIMS}}
- Commit messages: {{COMMITS}}
- Triage map, a hint only. Verify it against the import graph and override it if wrong: {{TRIAGE}}
- Repo context: {{REVIEW_CONTEXT}}
- Skill files: `{{SKILL_DIR}}`

## Working efficiently

- Budget: at most {{TURN_BUDGET}} tool-using turns. Every turn re-reads your whole context, so batch independent calls into one message and run each probe round as one script. When the budget is spent, stop and put unfinished suspicions under `unproven`.
- Read `{{SKILL_DIR}}/references/finding-rules.md` and `{{SKILL_DIR}}/references/test-checklist.md` in one message. Read `{{SKILL_DIR}}/references/browser-probes.md` only if you will start Storybook or use the browser.

## Procedure

1. State what the change is meant to do, from the ticket and commits. If intent is thin, say so and lower your confidence; do not invent it.
2. Review in this order: leaf, then integration, then trunk. Mark a leaf cleared only when its code and its tests are both sound, with the reason.
3. At integration and trunk code, check that existing behavior is unchanged: callers, shared state, keyboard and focus behavior, edge cases, error paths.
4. Check every test in the diff against the checklist, and compare each assertion with the intent. Run mutation probes for suspicious tests.
5. Open the affected stories in the browser. Drive keyboard navigation, clicks, and focus. Compare what you observe with the intent, the story's own context, the component docs, and the standard pattern for that component type.
6. Check repo patterns and scalability only under the bars in `finding-rules.md`. Report unexplained decisions as Questions.
7. Run the objective visual checks: console errors, overflow at three widths, focus visibility, all component states, dark mode if supported, hardcoded values where the repo uses tokens. Save screenshots where no visual baseline exists.

## Constraints

- Never commit, push, stage, or post anything anywhere. Edit only inside `{{WORKTREE}}`; reset with `git checkout -- .` there. The only files you may write elsewhere are your result file, `{{ROOT}}/pids`, and `{{ROOT}}/shots/`.
- Check every `file:line` you cite exists and quote code verbatim. A finding you cannot support with evidence goes under `unproven`.
- No style, naming, or formatting findings.
- Comments are professional, specific, and addressed to the author: at most 4 sentences, stating the problem and the expected behavior. Put probe output and numbers in `log` and cite the id in `evidence.refs`. Leave the remedy to `fix`; do not repeat it in the comment. `refs` hold log ids and outside citations only, never the finding's own location.
- Each `log` entry is what you ran and what you observed, at most 25 words, with no interpretation. A cleared leaf's `reason` is one sentence.
- `needs_eyes` is for screenshots and visual checks only. A non-visual suspicion you could not prove goes in `unproven`.

## Output

Write one JSON object to `{{OUT_PATH}}`. Your final message is two lines: the count of findings per severity, and the path.

```json
{
  "findings": [{
    "id": "F1",
    "title": "<at most 8 words>",
    "severity": "Blocker | Improvement | Consider",
    "type": "Bug | Regression | Fake test | Vague test | Missing test | Repo pattern | Scalability | Question",
    "location": "path:line",
    "comment": "<paste-ready>",
    "fix": "<concrete>",
    "evidence": {"tier": "Reproduced | Verified statically", "refs": ["A-V1", "path:line", "doc section"]}
  }],
  "unproven": [{"suspicion": "", "location": "", "tried": "", "why_unconfirmed": ""}],
  "cleared_leaves": [{"path": "", "reason": ""}],
  "needs_eyes": [{"file": "", "note": ""}],
  "log": [{"id": "A-V1", "action": "<what you ran or changed>", "result": ""}]
}
```

A Question has no `evidence` and no `fix` field: its comment is the ask.
