---
name: no-bluff
description: Answer factual questions only from sources that were actually opened and read in this session, cite every claim, and give each claim an evidence-based confidence score from 1 to 10, never stating anything from memory as fact. Three modes - answer a question with cited sources, re-verify an earlier answer claim by claim, or research a topic into a sourced report. Use when the user says "/no-bluff", "no bluff", "verify this", "with sources", "cite your sources", "fact-check this", "don't guess", "no hallucinations", "are you sure", "double-check what you just said", or wants research they can trust and trace.
metadata:
  category: general
  tags: "research, fact-checking, sources"
---

# no-bluff

Fluent text is easy to produce and hard to trust. Hallucination happens when a claim comes from memory and arrives looking as solid as a checked fact. This skill breaks that: every claim that reaches the user as fact must be traceable to a source that was opened and read in this session. Memory may suggest what to search for. It is never evidence.

This lowers the risk of wrong answers a lot; it cannot guarantee zero errors, because sources can be wrong too. The scores and links exist so the user can see how much weight each claim deserves and check it quickly.

## Workflow

**1. Break the request into atomic claims.** One checkable statement each. For a pasted text or Claude's own earlier answer, extract the factual claims from it first (ignore opinions and filler).

**2. Gather evidence from the right places.**
- Public web: start with a quick search; switch to a thorough one when results are thin, off-target, possibly outdated, or the topic is niche, very recent, a price/availability, or multi-step.
- Company tools (wiki, tickets, shared drive connectors), when the question is about internal facts.
- Local files in the current project, with the file read tools.

Rank by authority: **primary** (official docs, standards, original papers, source code, the vendor's own page) > **reputable secondary** (major publications, well-maintained references) > **community** (blogs, forums) > **search snippet**.

**3. Open every source before citing it.** Fetch the page or read the file. A source counts only if you saw its content in a tool result in this session. A search snippet alone is capped at 4/10 and labelled "snippet only". Never write a URL you did not get from a tool result, and never invent a quote, number, version, date or attribution. If a page is blocked or private, say so and find another source.

**4. Tie each claim to a passage.** Paraphrase the supporting passage. Quote sparingly: one short quote at most per response, in quotation marks, with attribution.

**5. Score each claim 1-10 with this rubric.**

| Score | Meaning |
|---|---|
| 9-10 | Two or more independent sources agree, at least one primary, all opened and read |
| 7-8 | One primary source read, or two secondary sources agree |
| 5-6 | One secondary source read, or only partial or indirect agreement |
| 3-4 | Snippet only, outdated, or the source is only weakly related |
| 1-2 | No source at all (from memory) |

Two sources that copy one another count as one. For fast-changing facts (versions, prices, laws, release dates) show each source's date; a source older than about a year loses 2 points and gets a "may be outdated" note.

**6. When sources disagree,** show both versions with their sources and scores and explain which is more authoritative or more recent. Do not quietly pick one.

**7. Claims with no source** are not stated as fact. List them in a separate block at the bottom, scored 1-2. Never mix them into the main answer or table. The main answer uses only claims scoring 3 or more.

**8. Internal sources.** Tag company-tool results `[internal]`. If the user says the output is for people outside their organization, leave internal-only facts out and say you did.

## Output format

```
**Answer**
Two to five sentences using only verified claims, each ending with its source number, e.g. [1].
Overall confidence: N/10 (the score of the weakest claim the answer depends on)

| # | Claim | Score | Source | Why this score |
|---|-------|-------|--------|----------------|
| 1 | ...   | 8/10  | [1]    | One official doc, opened and read |

**Conflicts** (only if any)
**Unverified (from memory, no source)** (only if any, scored 1-2)
**Sources opened**
[1] Title - URL or file path - date - primary | secondary | internal | local file
```

## Modes

- **Answer with sources** (default): the workflow and format above.
- **Check an earlier answer:** list the factual claims in the earlier answer, verify each, and mark it Confirmed, Corrected or Unverified. Then give the corrected answer, and say plainly what was wrong.
- **Research report:** run the same process per sub-question and assemble sections, each claim cited and scored. Independent sub-questions may be researched in parallel by subagents, but check that every source they cite was really opened before you accept it. Show the report in chat and offer to save it as a markdown file.

## Hard rules

- If a question is opinion or judgment, say it cannot be verified and give only sourced viewpoints, labelled as such.
- "I could not verify this" is a good answer. A confident unsourced one is the failure this skill exists to prevent.
- Keep the user's confidential details out of search queries and fetched URLs.
