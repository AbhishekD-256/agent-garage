# Test checklist

Stack: Storybook interaction tests (play functions) and Vitest. Tests prove behavior only if they check the **intended** behavior. An assertion that matches the code but not the intent is a fake test, however plausible it looks.

## Fake (false positive)

1. **Assertion edited to match the code.** An existing test's expected value changed in the diff and the ticket does not justify it.
2. **Assertion contradicts intent.** It conflicts with the test or story name, the docs, or the standard pattern. Example: "arrow down moves to option 2" asserts option 1.
3. **Vacuous.** The test still passes after the mutation probe breaks the behavior.
4. **Mocks the thing under test.** The mock returns exactly what the assertion expects.
5. **Assertions that never run.** A missing `await` on `userEvent.*`, `waitFor`, or `findBy*` in a play function; an `expect` inside `if (el)` or `try/catch`.
6. **Hidden or disabled checks.** `.skip`, `.only`, `.todo`, commented-out assertions, or a snapshot refreshed with `-u` and no explanation.

## Vague

7. **Loose matchers** as the only check: `toBeTruthy`, `toBeDefined`, `toHaveBeenCalled()` with no arguments or count.
8. **No outcome check after an action.** A play function clicks or presses keys but asserts only that something exists, not which element has focus or what changed.
9. **Behavior-free names:** "works", "renders correctly", "handles click".
10. **Snapshot-only** tests standing in for an interaction.

## Missing

11. **No test for new or changed logic**, or code with no caller wiring it up, so nothing exercises the behavior the change claims. Type: Missing test. Improvement.

Severity: a fake test proven to hide a bug (Reproduced) is a Blocker, subject to risk adjustment in [finding-rules.md](finding-rules.md). Everything else on the list is an Improvement.

## Mutation probes (scratch worktree only)

Run the test on the unmodified worktree first. It must pass; if it fails, that is a finding by itself.

**Vacuous test (item 3).** Break the behavior the test claims to cover: revert the source change (`git checkout <base-sha> -- <source file>`), or invert the condition, or return the wrong index. Rerun the test. Still passing means vacuous.

**Edited assertion (item 1).** Restore the old assertion (`git show <base-sha>:<test file>`), keep the new source, and run it. If the old assertion fails, behavior changed; check the ticket for whether that change was intended. Not justified: Blocker, "assertion edited to match a regression".

**Intent mismatch (item 2).** Drive the story in the browser (arrow keys, clicks, focus) and read the real result. Compare the observation with the test, the story name, the docs, and the standard pattern. Disagreement between any two is a finding.

After every probe, reset only the scratch worktree: `git -C $ROOT/<agent> checkout -- .`. Log each probe as an entry with your agent-prefixed id (`A-V1`, `C-V2`): what was changed, which command ran, the result.

## Running the tests

Use what the repo uses. Check `package.json` scripts: for example `vitest run <file>` for unit tests, and `test-storybook` or the Vitest Storybook project for play functions. In the browser, a play function runs when the story loads; failures appear in the Interactions panel.
