---
name: knowledge-gate
description: Use this skill whenever the user explicitly asks to be quizzed, tested, or knowledge-checked before delegating a coding task — trigger phrases like "quiz me first", "check my knowledge before this", "test me on this before you start", "knowledge check", "make sure I understand this before we proceed", or close variants. This is an opt-in pre-work gate for a feature, bug fix, refactor, or code review the user is about to hand off: ask a few adaptive questions grounded in the actual task and codebase, form a qualitative read of how well the user understands it, then either move straight into the work or give a short concept overview plus resource links first before proceeding. Also use this skill to read from or update the user's persistent knowledge log at ~/.claude/skills/knowledge-gate/knowledge-log.md. Do NOT trigger this automatically on ordinary coding requests — only when the user explicitly invokes a knowledge check in their message.
metadata:
  category: general
  tags: "learning, quiz, review"
---

# Knowledge Gate

## Why this exists

The user wants a deliberate pause before delegating real work to Claude — a moment to confirm they actually understand what's about to be built or changed, rather than reflexively approving whatever comes out. The goal is never to block them or make them feel tested in a punitive way. It's to surface, honestly, whether they're driving or just along for the ride — and if it's the latter, to hand them a fast on-ramp before the work happens anyway.

This skill never refuses to do the work. Even a weak showing just changes *how* the work gets delivered (more grounding first, more narration during), not *whether* it happens.

## When to trigger

Only on explicit invitation. Look for the user asking to be checked, quizzed, or tested on their understanding before a task — not for ordinary feature/bug/review requests on their own. If the user hasn't asked for a knowledge check, proceed normally and don't bring this up.

If unsure whether a phrase counts as an explicit invocation, lean toward asking a quick yes/no rather than launching a multi-question gate the user didn't actually request.

## The flow

### 1. Pin down the task

Get a one-sentence handle on what they're about to delegate (e.g. "add JWT refresh to the auth middleware", "fix the race condition in the queue worker"). If it's vague, ask them to point at the file/area or describe it briefly — you need this before you can ask grounded questions.

### 2. Recon before asking anything

Read the relevant files in the codebase yourself first — the function, module, or area the task touches. Questions should be specific to *this* code and *this* task, mixed with the underlying concept behind it. Generic trivia ("what is a closure?") is weaker than something like "this `useEffect` is missing a dependency — what would happen if we added `userId` to the array here?"

If the task is greenfield (no existing code to anchor to — e.g. a brand-new feature), questions lean more on the underlying concepts and design tradeoffs instead.

### 3. Check the knowledge log first

Before asking, read `~/.claude/skills/knowledge-gate/knowledge-log.md` if it exists (see format below). If this topic or a closely related one shows up in the "Recurring Gaps" section, weight your questions toward it — that's the area worth actually checking, rather than re-confirming things already established as solid.

### 4. Ask through the interaction tab (AskUserQuestion)

Always ask via the `AskUserQuestion` tool so the questions surface in the interaction tab and the user answers there — never type the questions out as plain chat and wait for a typed reply. Don't drip one question per message and ping-pong back and forth; put the round's questions into a single `AskUserQuestion` call and read the answers back from the tool result.

Because the tool is choice-based, keep the options **very short** — a few words each, just enough to label the candidate answers (the strongest one plus plausible-but-wrong distractors). The real signal comes from the explanation: in the question text, explicitly ask the user to pick the closest option **and explain their reasoning in detail using "Other"** (the tool always appends a free-text "Other" choice). That detail is what you actually evaluate — a bare pick tells you little, but the "why" behind it tells you whether they understand it. Give each question a short `header` (e.g. "Middleware order", "Race cause").

**Pacing:**
- One `AskUserQuestion` call can hold up to 4 questions. Start with a single call containing 1–2 questions mixing codebase-specifics and concept — this is the whole gate in the common case, no follow-up round.
- If the first round's picks and explanations are confident and on-target, stop there — don't open a second round just to hit a quota.
- If a pick or its explanation is wrong, guessed, or vague/"I don't know," you may open ONE more `AskUserQuestion` round (1–2 questions) that narrows in on the specific gap.
- Hard cap at 5 questions total across all rounds, and at most 2 rounds. This is a quick check, not an exam.

If the explanation amounts to "I don't know" — treat that as useful signal, not a failure to push past. Don't re-ask the same thing; move toward the overview.

### 5. Form a qualitative verdict

Don't score this numerically. Read the answers the way you'd read a teammate's understanding in conversation:

- **Solid** — specific, confident, shows the "why" not just the "what." Roughly the 60–70%+ bar the user wants.
- **Partial/weak** — vague, hedged, correct-sounding but shallow, or explicit "I don't know."

### 6. Branch

**Solid:** Brief, genuine acknowledgment ("good, you've clearly got the retry logic down") and move straight into the actual work. No overview needed.

**Partial/weak:**
1. Give a short, plain-language overview of the concept or code area — a few sentences, not an essay.
2. Give 2–4 resource links. Lean on known-good, authoritative sources (official docs, MDN, language/framework reference material) from your own knowledge first. Use a live web search to verify those links still resolve and to fill in anything more specific or current than what you'd confidently recall from memory.
3. Then proceed into the actual work anyway — but narrate more as you go: brief inline comments or short asides explaining *why* a particular approach was chosen, not just *what* was written. The goal is that by the end, the gap that showed up in the quiz has actually been addressed through exposure, not just flagged.

Keep the tone collaborative, not condescending — this is "here's a leg up," not "you failed."

### 7. Update the knowledge log

After the gate concludes (whichever branch), append a session entry to `~/.claude/skills/knowledge-gate/knowledge-log.md`. Create the file with the template below if it doesn't exist yet.

## Knowledge log format

Path: `~/.claude/skills/knowledge-gate/knowledge-log.md` — global, persists across all projects.

```markdown
# Knowledge Gate Log

## Recurring Gaps
<!-- Auto-maintained. One line per topic that's shown up as partial/weak more than once. -->
- topic-name — flagged Nx, last seen YYYY-MM-DD

## Session History

### YYYY-MM-DD HH:MM — <one-line task description>
- **Topic area:** <concept/code area covered>
- **Questions asked:** <brief list, not full transcript>
- **Verdict:** Solid / Partial / Weak — <one-line reasoning>
- **Resources given:** <links, or "none — solid">
- **Outcome:** Proceeded directly / Proceeded with overview + extra narration
```

When updating:
- Always append new sessions to the bottom of **Session History**, newest last.
- After appending, re-scan history for topics that have hit Partial/Weak two or more times, and update the **Recurring Gaps** section at the top accordingly (increment the count, update the date). This is the part of the file the user will actually skim, so keep it tight — one line per topic.
- The file is plain markdown by design — the user may open and edit it directly. Don't assume your last write is the only edit it's had.

## Guardrails

- This skill only ever activates on explicit request. If the user didn't ask for a knowledge check, don't bring up "should we do a knowledge check?" unprompted.
- Never let this gate become a hard blocker. The work always proceeds — the only variable is whether it's preceded by an overview and accompanied by more explanation.
- Keep questions in plain language. Avoid jargon-stacking a question to sound more rigorous than it needs to be.
- Don't ask more questions than necessary to form a verdict — respect the user's time, this is a quick check-in, not a certification exam.

## Example

> **User:** Quiz me first — I want to add rate limiting to the `/api/upload` endpoint.
>
> **Claude:** *(reads the route handler and existing middleware, then opens an `AskUserQuestion` round in the interaction tab)*
>
> **Question** (header: "Middleware order") — "This route already runs a `requestLogger`. Where would you slot rate limiting, and why? Pick the closest option and explain your reasoning in detail under 'Other'."
> - `Before logger`
> - `After logger`
> - `Doesn't matter`
>
> *(User picks `Before logger` and explains in "Other": "so we log every request including the ones we reject — better abuse visibility.")*
>
> **Claude:** *(reads the explanation — solid reasoning, so no second round needed)* Good, you've got the ordering tradeoff down. Moving into the change now.

*(If the explanation had been a bare pick or "not sure," Claude would open one more short `AskUserQuestion` round narrowing in — e.g. "What would a 10k-req/s burst hit first in this stack?" — then proceed either directly or with an overview.)*
