// Prompt text for each stage. System prompts live in prompts/*.md; the per-task prompt is built here.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export function loadPrompt(name) {
  return readFileSync(fileURLToPath(new URL(`../../prompts/${name}.md`, import.meta.url)), "utf8");
}

const section = (title, body) => `## ${title}\n${body}\n`;
const commandsText = (v) =>
  Object.entries(v)
    .filter(([, c]) => c)
    .map(([k, c]) => `- ${k}: ${c}`)
    .join("\n") || "(none known yet)";

export function analystPrompt({ task, kind }) {
  return [section("Task", task), kind === "spec" ? "The owner supplied a spec above, not just an idea.\n" : ""].join("\n");
}

export function specPrompt({ task, kind, analysis, feedback, verify }) {
  return [
    section("Task", task),
    kind === "spec" ? "The owner supplied a spec above. Keep its requirements as written.\n" : "",
    section("Analyst assumptions", analysis.assumptions.map((a) => `- ${a}`).join("\n") || "(none)"),
    section("Known verify commands", commandsText(verify)),
    feedback ? section("Your previous spec failed these checks. Fix them.", feedback) : "",
  ].join("\n");
}

export function builderPrompt({ task, specMd, pkg, progress, verify }) {
  return [
    section("Task", task),
    section("Spec", specMd),
    section("Your work package", JSON.stringify(pkg, null, 2)),
    section("Progress so far", progress || "(first package)"),
    section("Verify commands", commandsText(verify)),
  ].join("\n");
}

export function fixPrompt({ specMd, findings, failures }) {
  return [
    section("Spec", specMd),
    section("Reviewer findings (verbatim)", findings.length ? findings.map((f) => JSON.stringify(f)).join("\n") : "(none)"),
    section("Checks that failed", failures.length ? failures.map((f) => `- ${f}`).join("\n") : "(none)"),
    "Fix every item above in your working directory, using the rules in your instructions. Report the package id `fix`.\n",
  ].join("\n");
}

export function verifierPrompt({ specMd, scenarios, commandResults }) {
  const list = scenarios.map((s) => `### ${s.id} (${s.kind}, requirement ${s.requirement})\n${s.text}`).join("\n\n");
  return [
    section("Spec", specMd),
    section("Scenarios to verify", list),
    section("Project checks the factory already ran", commandResults || "(none)"),
  ].join("\n");
}

export function reviewerPrompt({ specMd, patch }) {
  const max = 200_000;
  const body = patch.length > max ? `${patch.slice(0, max)}\n[diff truncated: ${patch.length - max} more characters]` : patch;
  return [section("Spec", specMd), section("Diff", "```diff\n" + body + "\n```")].join("\n");
}
