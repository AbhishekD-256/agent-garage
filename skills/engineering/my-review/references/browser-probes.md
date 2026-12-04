# Browser probes

Read this only when you will start Storybook or use the browser.

- **Start Storybook:** the command from `REVIEW_CONTEXT.md`, else the repo's `storybook` script, run in your worktree with `-p <your port> --ci`, in the background. Append the PID to `$ROOT/pids`. Wait until `http://localhost:<port>/index.json` responds.
- **Find stories** for the changed components in `index.json` (entries whose `importPath` is a changed file) and by grepping for stories that import them.
- **Browser:** the built-in browser tools, in your own tab. Story URL: `http://localhost:<port>/iframe.html?id=<story-id>&viewMode=story`. Full UI with the Interactions panel: `http://localhost:<port>/?path=/story/<story-id>`.
- **Read live state** with the page-JS tool (for example `document.activeElement`).
- **Screenshots:** 375, 768, and 1280 px wide, saved to `$ROOT/shots/`.
- **No browser tools?** Say so, and limit yourself to Verified statically.
