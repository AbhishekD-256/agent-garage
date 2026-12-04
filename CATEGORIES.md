# Categories

Every skill lives in exactly one category folder: `skills/<category>/<skill-name>/SKILL.md`.
This file is the controlled list. A category that is not here does not exist.

## The list

| Category | What belongs here | First residents | Likely future skills |
|---|---|---|---|
| `general` | Skills that are not tied to software or media: interviews, grilling, quizzes, sourced research, decision support, handoffs, summaries, writing | quiz-me, knowledge-gate, no-bluff | decision-matrix, pre-mortem, compare-options, handoff, write-readme |
| `engineering` | Single-purpose software work: **specs, PRDs, tickets**, code review, debugging, TDD, refactoring, PRs | my-review | spec-write, spec-to-tickets, debugging, tdd |
| `software-factory` | **Orchestrators** that chain several skills and agents from spec to shipped software | (none yet) | factory-run, factory-plan-to-pr, factory-review-gate |
| `media` | Video editing, animation and photo editing | (none yet) | video-cut-silence, video-subtitles, animation-storyboard, photo-batch-retouch |

Outside the categories:

- `skills/in-progress/`: drafts. Each has `metadata: internal: "true"` and is left out of the manifest.
- `skills/deprecated/`: retired skills, kept for history, left out of the manifest.
- `agents/`: flat folder of Claude subagent definitions, one `.md` file each.
- `mods/`: flat folder of Claude-only mods, one folder each.

## Which category? (check in this order)

1. Does it coordinate other skills or agents end to end, from spec to shipped software? -> `software-factory`
2. Is the output a video, an animation or a photo? -> `media`
3. Is it about doing software work (including writing specs)? -> `engineering`
4. Anything else, meaning it works the same in any field -> `general`

The test for `general` is whether the skill would be just as useful to someone who never writes code or edits media. `general` is not a dumping ground: if one theme in it grows to about five skills (say `research-*`), that theme becomes its own category.

## Naming

- Names are kebab-case, unique across the whole repo, and equal to the folder name. The spec requires the match, and the install tool keeps only the first of two skills with the same name.
- **Categories exist only in this repo.** Installing flattens every skill into one folder (`.agents/skills/<name>`), so a user's machine never sees `media/` or `engineering/`. The name has to carry the grouping.
- So skills that belong to a family share a prefix: `video-*`, `animation-*`, `photo-*`, `spec-*`, `factory-*`. Skills that stand alone (quiz-me, no-bluff) need no prefix.
- Agents follow the same prefixes: `agents/video-editor.md`, `agents/factory-architect.md`.

## Frontmatter for every skill

```yaml
---
name: video-cut-silence
description: What it does and when to use it. Include trigger phrases.
metadata:
  category: media
  tags: "video, editing"
---
```

- `metadata.category` must equal the folder's category. A CI script checks it.
- `metadata.tags` is a comma-separated string (the spec allows string values only). Use it for secondary labels: `video` vs `photo` inside `media`, or `thinking` vs `research` inside `general`.

## When to split or add

- **Add a category** only if at least three skills exist or are concretely planned, none fits an existing category, and this file is updated in the same change.
- **Split `general`** by theme (for example `research`) once that theme passes about 5 skills.
- **Split `media`** into `video`, `animation` and `photo` once it passes about 15 skills.
- **Split specs out of `engineering`** into `planning` once `spec-*` skills pass about 5, or once non-software projects use them regularly.
- **Move agents into `agents/<category>/`** once there are more than about 15.

Because skill names never change in a split, installed skills keep working. Only folder paths and the manifest change, and a script regenerates the manifest.

## Checks run on every change

1. Every `SKILL.md` frontmatter parses, and `name` and `description` are present (description at most 1024 characters).
2. `name` equals the folder name, and no two skills share a name.
3. `metadata.category` equals the category folder.
4. Every skill outside `in-progress/` and `deprecated/` is listed in `.claude-plugin/plugin.json`, and nothing in the manifest points to a missing folder.
5. The README skills table matches the folders.
