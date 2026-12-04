# Finding rules

## Evidence tiers

Every finding except a Question names its tier and cites it. Cite log entries by id with the agent letter: `A-V2`, `C-V3`.

| Tier | Counts as |
|---|---|
| Reproduced | A browser probe, failing test, mutation result, or command output, logged as a log entry (for example `C-V3`) |
| Verified statically | Specific `file:line` code, a doc section, a standard (cite the WAI-ARIA Authoring Practices pattern), or at least 3 precedent files |
| Unproven | Neither. Goes to "Couldn't verify" with the suspicion, what was tried, and why it could not be confirmed. Never a finding, never paste-ready. |

Static-only runs cannot produce Reproduced.

## Severity

| Level | Meaning |
|---|---|
| Blocker | Can cause a regression, an unhandled edge case, or a bug that breaks existing behavior or builds. Includes a test proven to be edited to match buggy behavior. |
| Improvement | Breaks nothing now but is worth fixing: performance, accessibility gap, a risky path with no meaningful test, a weak, vague, or fake test that masks nothing, a repo-pattern deviation, a scalability mechanism. |
| Consider | Optional behavior-level suggestion. Every Question is Consider. |

Risk adjustment (all levels except Consider): trunk or integration code with no feature gate keeps or raises the level. A leaf component fully behind a gate drops one level.

## Finding types

**Bug** and **Regression**: broken or changed behavior against intent. Evidence per the tiers.

**Fake test**, **Vague test**, and **Missing test**: see [test-checklist.md](test-checklist.md).

**Repo pattern**: report only when (a) the standard is written down (`REVIEW_CONTEXT.md`, `CONTRIBUTING`, `CLAUDE.md`, lint config, an ADR) and the comment cites it, or (b) at least 3 existing files in the same area follow one pattern, the diff deviates, and the comment cites those files. Neither holds: drop it, do not downgrade it. Default Improvement; Blocker only when the deviation causes a real break, such as bypassing the shared store and creating inconsistent state.

**Scalability**: name the mechanism (an unbounded list with no virtualization, an O(n²) loop over server data, a re-render per keystroke across a large tree). "Might not scale" is dropped.

**Question**: an unexplained decision. Report only when all three hold:
1. The code departs from the obvious approach or the repo's pattern: a workaround, magic number or delay, `setTimeout`, disabled lint rule, swallowed error, order-dependent call, or odd condition.
2. Nothing explains it in the ticket, PR description, commit message, or an adjacent comment.
3. A later reader could plausibly "fix" it and break something.

The comment asks for the reason and suggests a short "why" comment. It never guesses the reason. Always Consider. At most 5 per review, ranked by risk. A Question needs no evidence tier: the three conditions are its justification. A defect found while investigating one is a separate finding, or goes to Couldn't verify.

## Comments

Professional and specific, addressed to the author. One issue per comment, at most 4 sentences, anchored to a single `file:line`. State the problem and the expected behavior. Probe output and numbers belong in the log; cite the id in Evidence and keep them out of the comment. No sarcasm, no taste.
