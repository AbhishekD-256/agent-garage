// Pure helpers for the ship stage: remote URL parsing, secret scan, and the PR body.
// Nothing here talks to the network or to git.
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { taskDir, readState } from "./state.mjs";

const REMOTE_FORMS = [
  /^https?:\/\/(?:[^@/]+@)?([^/]+)\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/, // https://github.com/owner/repo(.git)
  /^ssh:\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/, // ssh://git@github.com/owner/repo.git
  /^(?:[^@/\s]+@)?([^:/\s]+):([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/, // git@github.com:owner/repo.git
];

// Returns { host, owner, repo } for a hosted remote URL, or null for a local path or anything else.
export function parseRemote(url) {
  for (const re of REMOTE_FORMS) {
    const m = (url ?? "").trim().match(re);
    if (m) return { host: m[1].replace(/:\d+$/, ""), owner: m[2], repo: m[3] };
  }
  return null;
}

export const parseOwner = (url) => parseRemote(url)?.owner ?? null;

const SECRET_PATTERNS = [
  ["AWS access key", /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ["AWS secret key", /\baws_?secret_?access_?key\b\s*[:=]\s*["']?\S{16,}/i],
  ["GitHub token", /\bgh[pousr]_[A-Za-z0-9]{36,}\b|\bgithub_pat_[A-Za-z0-9_]{22,}\b/],
  ["GitLab token", /\bglpat-[A-Za-z0-9_-]{20,}/],
  ["npm token", /\bnpm_[A-Za-z0-9]{36}\b/],
  ["Slack token", /\bxox[baprs]-[A-Za-z0-9-]{10,}/],
  ["Stripe key", /\b[sr]k_live_[A-Za-z0-9]{16,}/],
  ["private key", /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY(?: BLOCK)?-----/],
  ["API key (sk-)", /\bsk-[A-Za-z0-9_-]{20,}\b/],
  ["Google API key", /\bAIza[0-9A-Za-z_-]{35}\b/],
  ["JWT", /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
  ["credentials in a URL", /\b[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:[^/\s@]{3,}@/i],
  ["secret in an environment file", /^\s*(?:export\s+)?[A-Z0-9_]*(?:API_?KEY|SECRET|TOKEN|PASSWORD|PASSWD|PRIVATE_?KEY)[A-Z0-9_]*\s*=\s*["']?(?!https?:\/\/)[^\s"'$<{][^\s"']{11,}/],
  ["hard-coded credential", /\b(?:api[_-]?key|secret|token|passwd|password)\b\s*[:=]\s*["'][A-Za-z0-9_\-/+=.]{16,}["']/i],
];

const firstHit = (line) => SECRET_PATTERNS.find(([, re]) => re.test(line))?.[0] ?? null;

// Looks only at lines a diff adds (also accepts `git log -p --format=commit:%H` output, and then names the
// commit). Returns { file, line, kind[, commit] } for each hit and never the matched text, so a report of a
// secret does not itself spread it. Short passwords are a known blind spot.
export function secretScan(patch) {
  const found = [];
  let file = null;
  let line = 0;
  let commit = null;
  for (const text of (patch ?? "").split("\n")) {
    if (text.startsWith("commit:")) {
      commit = text.slice(7, 14);
      file = null;
      continue;
    }
    const header = text.match(/^diff --git a\/.+? b\/(.+)$/);
    if (header) {
      file = header[1];
      continue;
    }
    const hunk = text.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunk) {
      line = parseInt(hunk[1], 10);
      continue;
    }
    if (file === null || text.startsWith("+++") || text.startsWith("---")) continue;
    if (text.startsWith("+")) {
      const kind = firstHit(text.slice(1));
      if (kind) found.push({ file, line, kind, ...(commit ? { commit } : {}) });
      line++;
    } else if (text.startsWith(" ")) {
      line++;
    }
  }
  return found;
}

// The same patterns over free text, for the PR description. Returns { line, kind }.
export function secretScanText(text) {
  const found = [];
  (text ?? "").split("\n").forEach((l, i) => {
    const kind = firstHit(l);
    if (kind) found.push({ line: i + 1, kind });
  });
  return found;
}

// Removes the user:password part of any URL in a string, so a remote with embedded credentials never
// reaches a log, a state file or a message.
export const redactUrl = (text) => String(text ?? "").replace(/(:\/\/)[^/@\s]+@/g, "$1***@");
export const redact = redactUrl;

// How to name the remote's repository to gh, so gh cannot pick a different one (a fork's upstream, say).
export function ghRepoSlug(parsed) {
  if (!parsed) return null;
  return parsed.host.toLowerCase() === "github.com" ? `${parsed.owner}/${parsed.repo}` : `${parsed.host}/${parsed.owner}/${parsed.repo}`;
}

// A gh --jq filter that keeps only PRs whose head repository belongs to the remote's owner, so a stranger's
// fork PR with the same branch name is not taken for ours. An odd-looking owner is never put in the filter.
export function prListJq(owner) {
  if (owner && /^[A-Za-z0-9._-]+$/.test(owner)) return `[.[] | select(.headRepositoryOwner.login == "${owner}")][0].url // empty`;
  return ".[0].url // empty";
}

const readIf = (path) => (existsSync(path) ? readFileSync(path, "utf8") : null);
const readJsonIf = (path) => {
  const t = readIf(path);
  try {
    return t ? JSON.parse(t) : null;
  } catch {
    return null;
  }
};
const cell = (text, max) => {
  const flat = String(text ?? "").replace(/\s+/g, " ").trim();
  const cut = flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
  return cut.replace(/\|/g, "\\|").replace(/`/g, "'");
};
const usd = (n) => `$${(n ?? 0).toFixed(2)}`;

const MAX_TABLE = 45_000;
const MAX_BODY = 60_000;

// The PR description, written from the task's files only. Hidden checks appear by title and result,
// never by their scenario text.
export function buildPrBody(repo, id, { verify = {}, includes = [] } = {}) {
  const dir = taskDir(repo, id);
  const state = readState(repo, id);
  const task = (readIf(join(dir, "task.md")) ?? "").trim();
  const analysis = readJsonIf(join(dir, "analysis.json"));
  const plan = readJsonIf(join(dir, "plan.json"));
  const verifyJson = readJsonIf(join(dir, "verify.json"));
  const review = readJsonIf(join(dir, "review.json"));
  const holdout = readIf(join(repo, ".factory/holdout", `${id}.md`)) ?? readIf(join(repo, ".factory/done", id, "holdout.md")) ?? "";
  const holdoutTitles = holdout.split(/^## /m).slice(1).map((s) => s.split("\n")[0].trim());

  const out = [];
  out.push("## Summary", task.slice(0, 1500), "");
  out.push("> Generated by factory-run. No person read this code before this PR was opened. Please read the diff and run the checks before merging.", "");

  if (plan?.requirements?.length) {
    out.push("## What was built");
    for (const r of plan.requirements) out.push(`- ${r.id}: ${r.scenarios.map((s) => cell(s, 160)).join("; ")}`);
    out.push("");
  }

  if (verifyJson?.scenarios?.length) {
    out.push("## Evidence", "", "| Check | Status | Command | Evidence |", "|---|---|---|---|");
    let size = 0;
    let shown = 0;
    for (const s of verifyJson.scenarios) {
      const n = parseInt(s.id.slice(1), 10);
      const label = s.kind === "holdout" ? `${s.id} (hidden): ${cell(holdoutTitles[n - 1] ?? s.requirement, 80)}` : `${s.id}: ${cell(s.requirement, 40)}`;
      const row = `| ${label} | ${s.status} | \`${cell(s.command, 120)}\` | ${cell(s.evidence, 200)} |`;
      if (size + row.length > MAX_TABLE) break;
      out.push(row);
      size += row.length;
      shown++;
    }
    if (shown < verifyJson.scenarios.length) out.push("", `Evidence table truncated: ${verifyJson.scenarios.length - shown} more rows not shown.`);
    out.push("");
  }

  if (verifyJson?.commands?.length) {
    out.push("## Project checks (task branch)");
    for (const c of verifyJson.commands) out.push(`- ${c.name} (\`${cell(c.command, 120)}\`): exit ${c.code}`);
    out.push("", "They were run again on the merged result before this PR was opened.", "");
  }

  out.push("## Review");
  const findings = review?.findings ?? [];
  if (findings.length === 0) out.push("- No remaining findings.");
  for (const f of findings) out.push(`- ${f.severity}: ${cell(f.file, 80)}: ${cell(f.claim, 240)}`);
  out.push("");

  out.push("## Process");
  out.push(`- Fix rounds: ${state.fixRounds}`);
  out.push(`- Tamper check: ${(review?.tamper ?? []).length === 0 ? "clean" : "flagged, see the review"}`);
  out.push(`- Estimated usage: ${usd(state.costUsd)}`, "");

  if (analysis) {
    out.push("## Assumptions and risk", `- Risk: ${analysis.risk}. Size: ${analysis.size}.`);
    for (const a of analysis.assumptions ?? []) out.push(`- ${cell(a, 240)}`);
    out.push("");
  }

  if (includes.length) {
    out.push("## Includes earlier factory tasks (merge those first)");
    for (const t of includes) out.push(`- ${t}`);
    out.push("");
  }

  out.push("## Reproduce", "```bash", `git fetch origin factory/${id}`, `git switch factory/${id}`);
  for (const k of ["setup", "test", "lint", "build"]) if (verify[k]) out.push(verify[k]);
  out.push("```", "");

  let body = out.join("\n");
  if (body.length > MAX_BODY) body = `${body.slice(0, MAX_BODY - 80)}\n\n(Description truncated to fit GitHub's size limit.)`;
  return body;
}
