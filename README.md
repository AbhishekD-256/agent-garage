# agent-garage

Skills, agents and mods for building software and making media. One repo, one place to install from.

The skills use the open [Agent Skills](https://agentskills.io/specification) format (a folder with a `SKILL.md`), so they work in any tool that supports it. They were written and tested in Claude Code. Other tools should load them, but how well each one behaves there is not tested.

## What is inside

| Category | Skill | What it does |
|---|---|---|
| general | `quiz-me` | Interviews you about a plan with clickable question cards, one at a time, with a recommended answer first. |
| general | `no-bluff` | Answers only from sources it actually opened, and gives every claim a 1-10 confidence score. |
| general | `knowledge-gate` | An opt-in quiz before you hand off a coding task. Adapts to what you already know. |
| engineering | `my-review` | Risk-based review of a pull request or local branch. Every finding carries evidence, and the report goes to you, never posted. |
| software-factory | `factory-run` | A software factory: takes a task from plain words to verified, reviewed commits on a local branch with no human step, and can then open a draft PR for you to review and merge. Runs in git worktrees on your machine; the model is called through the `claude` CLI. Needs Node 22, git, the `claude` CLI, and `gh` for PRs. Tested with a scripted agent, and run end to end on two real tasks with the live `claude` CLI (both passed first time); the fix loop and the PR step have not run against real services. |

Mods (Claude Code only):

| Mod | What it does |
|---|---|
| `read-aloud` | A button above the prompt that reads Claude's last reply out loud. macOS; best with Apple Silicon (Kokoro voice). |

Categories are listed in [CATEGORIES.md](CATEGORIES.md), with the rules for where a new skill goes. The media category will appear when its first skill is added.

## Install

Pick one route per tool. Using two installs every skill twice.

**Any tool** (Claude Code, Codex, Cursor, Copilot and others) with the [`skills` CLI](https://github.com/vercel-labs/skills):

```bash
npx skills add AbhishekD-256/agent-garage
```

**Claude Code**, at the prompt of a terminal session:

```text
/plugin install agent-garage --marketplace AbhishekD-256/agent-garage
```

Or from a shell:

```bash
claude plugin install agent-garage --marketplace AbhishekD-256/agent-garage
```

In the Claude desktop app, where `/plugin` does not run: click + next to the prompt box, then Plugins, Add marketplace with `AbhishekD-256/agent-garage`, then Add plugin.

**The read-aloud mod** is a separate plugin in the same marketplace:

```bash
claude plugin install read-aloud --marketplace AbhishekD-256/agent-garage
```

## Layout

```text
skills/<category>/<skill-name>/SKILL.md   portable skills
agents/                                    subagent definitions (Claude format)
mods/<mod-name>/                           Claude Code mods
scripts/check-skills.mjs                   checks run on every change
```

Run the checks locally with `node scripts/check-skills.mjs`.

## License

[MIT](LICENSE)
