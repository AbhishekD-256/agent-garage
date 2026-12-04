---
name: quiz-me
description: Interview the user about a plan, design, idea or decision using clickable question cards (the AskUserQuestion tool) instead of plain-text questions. Asks one question at a time, puts Claude's recommended answer first, and keeps going until every open decision is settled, then summarizes what was decided. Use when the user says "quiz-me", "/quiz-me", "ask me questions about this plan", "interview me with options", "grill me with cards", "poke holes in this using the question tool", or wants to stress-test a plan through multiple-choice questions. If the user instead wants to be tested on their own knowledge before delegating a coding task, knowledge-gate fits better.
metadata:
  category: general
  tags: "interview, planning, decisions"
---

# quiz-me

Stress-test the user's plan by interviewing them with clickable question cards. This is the same job as grill-me, but every question is an `AskUserQuestion` card, so the user answers with a click instead of typing. Clicking is faster, and a recommended option lets them agree in one step when Claude's pick is right.

If `AskUserQuestion` is not available in this environment (it is a deferred tool in some sessions; load it first with the tool-search tool), fall back to plain-text questions: one at a time, each with a recommended answer and 2-4 lettered options.

## How to run it

**1. Look before you ask.** If a question can be answered by reading the project (code, docs, config, earlier conversation), read it instead of asking. Mention in a line what you found. Only ask what the files cannot answer, because every unnecessary question costs the user attention.

**2. Map the decisions first.** Before the first card, list for yourself the open decisions in the plan and which depend on which. Ask root decisions first; a later answer often becomes obvious once an earlier one is settled.

**3. One question per card.** Ask a single question per `AskUserQuestion` call. Later questions depend on earlier answers, so batching would force you to guess.

**4. Make each card stand on its own.** The user may see only the card, not your earlier text. So:
- The question names the specific thing and the consequence, not "which approach?" but "The export runs nightly and the table has 2M rows. Should it stream or batch?"
- `header` is a 1-2 word label (max 12 characters).
- Give 2-4 real alternatives. Do not add an "Other" option; the tool adds it.
- Put your recommended answer **first**, end its label with `(Recommended)`, and use its description to say why and what it trades off. Describe the other options by what they cost or buy, not just what they are.
- Use `multiSelect: true` only when the answers are not mutually exclusive.
- When no fixed list fits (for example "why do you want this?"), still offer 2-4 plausible guesses grounded in what you know; the user can write their own through Other.

**5. Build on the answer.** Ask Socratically: base the next question on the last answer or on something you found. Point out when two answers conflict, when an assumption looks weak, or when a case is missing ("you said X, but that breaks when Y"). The goal is to find what the plan is missing, not to fill in a form. Include at least one question on the riskiest assumption.

**6. Treat free text as the real answer.** If the user picks Other and types something, or sends a message instead of choosing, follow what they said. Do not re-ask the same card.

**7. Stop when understanding is shared.** Stop when every open decision is settled and no branch still depends on an unanswered one. Do not pad with extra questions. If the user named a count ("10 questions") or says stop, obey that instead.

## Ending

Give a short summary in chat, nothing written to disk unless the user asks:

- **Decided:** the decisions, one line each
- **Assumptions:** what we are taking as true without proof
- **Risks / open points:** what could still go wrong or stays undecided
- **Next steps:** the first concrete actions

Do not start building after the interview unless the user asks. The interview is the deliverable.
