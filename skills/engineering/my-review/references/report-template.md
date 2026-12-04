# Report format

`scripts/render_report.py` writes this file from `meta.json` and `final.json`, so the format cannot drift. This page defines it. Compact and complete: every fact appears in exactly one section.

```
# my-review: PR #<n> <title>   (or: branch <name>)
Depth: Basic | Standard | Deep[, unvalidated][, reason] · Intent confidence: High | Medium | Low · Mode: Full | Static-only

## Verdict
Overall risk: Low | Medium | High: <one-line reason>
Recommendation: Approve | Comment | Request changes

## Triage
File map (inferred, no REVIEW_CONTEXT.md): `path` trunk | integration | leaf · ...
Cleared leaves:
- `path`: <why code and tests are sound>
Safety: must not change: <..> · impact if wrong: <..> · gated / rollback: <..>

## Proof
Present: <..>
Missing: <..>

## Findings

### [Blocker] <title>: <Bug | Regression | Fake test | Vague test | Missing test | Repo pattern | Scalability | Question>
`path/file.ts:42`
Comment: <paste-ready, at most 4 sentences, addressed to the author>
Fix: <concrete>
Evidence: <Reproduced | Verified statically>: <log ids and citations>   Agreement: A+B

### [Improvement] ...
### [Consider] ...

## Couldn't verify
- <suspicion> (`location`): tried <..>; not confirmed because <..>

## Needs your eyes
- `shots/<review-name>/<file>.png`: <what to look at, and why no baseline existed>

## Verification log
C-V1: <what was run or changed> → <result>

Delete this file after reading.
```

## Rules

- **Recommendation** (computed by the script): any Blocker means Request changes. Any Improvement, or a trunk or integration area left unverified, means Comment. Otherwise Approve.
- **Unvalidated:** a Basic report says so in the Depth line. Standard and Deep reports do not.
- **No repetition across sections.** Findings do not restate triage. Evidence lines cite log ids and add only a few words; the Verification log holds the full command and result once. Cleared leaves appear only under Triage. Comments never repeat probe output.
- **Verification log:** only entries cited by a surviving finding, cleared leaf, or Couldn't-verify item, with agent prefixes unchanged (`A-V2`, `C-V3`).
- **Agreement** appears only in Deep reports, for findings both reviewers reached independently.
- **Needs your eyes** is for screenshots and visual checks only. Non-visual suspicions belong under Couldn't verify.
- **Questions** have no Fix and no Evidence line.
- **Omit empty sections.** No "none" placeholders, except a static-only Verification log, which says "No code run."
- **Order:** Blockers, then Improvements, then Considers.
- **Chat summary** (separate from this file): verdict, counts per severity, file path. At most 8 lines, shorter than the diff.
