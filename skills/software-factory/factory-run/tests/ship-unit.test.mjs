import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { makeRepo } from "./helpers.mjs";
import { addTask, updateState, taskDir } from "../scripts/lib/state.mjs";
import { parseRemote, parseOwner, secretScan, secretScanText, redactUrl, redact, ghRepoSlug, prListJq, buildPrBody } from "../scripts/lib/ship.mjs";
import { analysis, specResult, plan, holdoutMd } from "./fixtures.mjs";

// Tokens are assembled at runtime so no real-looking secret sits in the repository.
const FAKE = {
  aws: "AK" + "IA" + "ABCDEFGHIJKLMNOP",
  github: "gh" + "p_" + "a".repeat(36),
  slack: "xo" + "xb-" + "1234567890-abcdefghij",
  pem: "-----BEGIN " + "RSA PRIVATE KEY-----",
  anthropic: "s" + "k-" + "ant-api03-" + "x".repeat(30),
  google: "AI" + "za" + "A".repeat(35),
};
const hunk = (file, lines, start = 1) =>
  `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -${start},3 +${start},${lines.length} @@\n${lines.join("\n")}\n`;

test("parseRemote and parseOwner read GitHub remote URLs and return null for anything else", () => {
  assert.deepEqual(parseRemote("git@github.com:AbhishekD-256/agent-garage.git"), { host: "github.com", owner: "AbhishekD-256", repo: "agent-garage" });
  assert.deepEqual(parseRemote("https://github.com/acme/widgets"), { host: "github.com", owner: "acme", repo: "widgets" });
  assert.deepEqual(parseRemote("https://github.com/acme/widgets.git"), { host: "github.com", owner: "acme", repo: "widgets" });
  assert.deepEqual(parseRemote("https://user@github.com/acme/widgets.git"), { host: "github.com", owner: "acme", repo: "widgets" });
  assert.deepEqual(parseRemote("ssh://git@github.com/acme/widgets.git"), { host: "github.com", owner: "acme", repo: "widgets" });
  assert.equal(parseOwner("git@github.com:acme/widgets.git"), "acme");
  for (const local of ["/tmp/x/remote.git", "file:///tmp/x/remote.git", "git@github.com:solo.git", ""]) {
    assert.equal(parseRemote(local), null, local);
    assert.equal(parseOwner(local), null, local);
  }
});

test("secretScan flags common token formats in added lines, with file and line, and never repeats the secret", () => {
  for (const [kind, secret] of Object.entries(FAKE)) {
    const patch = hunk("src/config.js", ["+const a = 1;", `+const x = "${secret}";`], 10);
    const found = secretScan(patch);
    assert.equal(found.length, 1, kind);
    assert.equal(found[0].file, "src/config.js");
    assert.equal(found[0].line, 11);
    assert.ok(found[0].kind.length > 0);
    assert.equal(JSON.stringify(found).includes(secret), false, `${kind} value must not be repeated`);
  }
  const generic = secretScan(hunk("a.js", [`+const apiKey = "a1b2c3d4e5f6g7h8i9j0";`]));
  assert.equal(generic.length, 1);
});

test("secretScan ignores removed lines, context, short values and environment lookups", () => {
  assert.deepEqual(secretScan(hunk("a.js", [`-const x = "${FAKE.aws}";`, " const y = 2;"])), []);
  assert.deepEqual(secretScan(hunk("a.js", ["+const apiKey = process.env.API_KEY;", '+const password = "changeme";', "+const id = 12345678901234567890;"])), []);
  assert.deepEqual(secretScan(""), []);
});

function taskWithArtifacts() {
  const repo = makeRepo();
  const t = addTask(repo, { text: "Add a greet function\n\nIt should say hi to a name." });
  const dir = taskDir(repo, t.id);
  writeFileSync(join(dir, "analysis.json"), JSON.stringify({ ...analysis, risk: "low", size: "small", assumptions: ["plain node"] }));
  writeFileSync(join(dir, "spec.md"), specResult.specMd);
  writeFileSync(join(dir, "plan.json"), JSON.stringify(plan));
  writeFileSync(
    join(dir, "verify.json"),
    JSON.stringify({
      commands: [{ name: "test", command: "node --test", code: 0, tail: "" }],
      scenarios: [
        { id: "S1", kind: "public", requirement: "R1", status: "pass", command: "node greet.mjs a", evidence: "hi a", observed: "ok" },
        { id: "H1", kind: "holdout", requirement: "R1", status: "pass", command: "node greet.mjs ''", evidence: "hi ", observed: "ok" },
        { id: "H2", kind: "holdout", requirement: "R1", status: "pass", command: "node greet.mjs é", evidence: "hi é", observed: "ok" },
        { id: "H3", kind: "holdout", requirement: "R1", status: "pass", command: "node greet.mjs x", evidence: "hi x", observed: "ok" },
      ],
      passed: true,
    }),
  );
  writeFileSync(join(dir, "review.json"), JSON.stringify({ findings: [{ severity: "minor", file: "greet.mjs", claim: "name could be trimmed", fix: "trim it" }], tamper: [] }));
  mkdirSync(join(repo, ".factory/holdout"), { recursive: true });
  writeFileSync(join(repo, ".factory/holdout", `${t.id}.md`), holdoutMd);
  updateState(repo, t.id, { costUsd: 0.05, fixRounds: 1 });
  return { repo, id: t.id };
}

test("buildPrBody tells a reviewer what was built, what was proven, and what nobody checked", () => {
  const { repo, id } = taskWithArtifacts();
  const body = buildPrBody(repo, id, { verify: { test: "node --test" } });
  assert.match(body, /Add a greet function/);
  assert.match(body, /R1/);
  assert.match(body, /S1/);
  assert.match(body, /\bhi a\b/); // evidence for the public scenario
  assert.match(body, /H1[^\n]*empty name/); // a hidden check, by title
  assert.match(body, /fix rounds?:? ?1/i);
  assert.match(body, /\$0\.05/);
  assert.match(body, /name could be trimmed/); // the remaining minor finding
  assert.match(body, /No person read/i);
  assert.match(body, /node --test/);
  assert.match(body, /plain node/); // an analyst assumption
});

test("buildPrBody never carries a hidden scenario's wording", () => {
  const { repo, id } = taskWithArtifacts();
  const body = buildPrBody(repo, id, { verify: {} });
  assert.doesNotMatch(body, /HOLDOUT-SECRET/);
});

test("buildPrBody lists earlier unmerged factory tasks, and stays under the size limit", () => {
  const { repo, id } = taskWithArtifacts();
  assert.match(buildPrBody(repo, id, { verify: {}, includes: ["001-earlier-task"] }), /001-earlier-task/);
  const dir = taskDir(repo, id);
  const many = Array.from({ length: 600 }, (_, i) => ({ id: `S${i}`, kind: "public", requirement: "R1", status: "pass", command: "x".repeat(400), evidence: "y".repeat(4000), observed: "" }));
  writeFileSync(join(dir, "verify.json"), JSON.stringify({ commands: [], scenarios: many, passed: true }));
  const body = buildPrBody(repo, id, { verify: {} });
  assert.ok(body.length < 60000, `body is ${body.length} characters`);
  assert.match(body, /truncated/i);
});

test("buildPrBody escapes table-breaking characters in evidence", () => {
  const { repo, id } = taskWithArtifacts();
  const dir = taskDir(repo, id);
  writeFileSync(join(dir, "verify.json"), JSON.stringify({ commands: [], scenarios: [{ id: "S1", kind: "public", requirement: "R1", status: "pass", command: "echo a|b", evidence: "line1\nline2 | pipe", observed: "" }], passed: true }));
  const rows = buildPrBody(repo, id, { verify: {} }).split("\n").filter((l) => l.startsWith("| S1"));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].split(/(?<!\\)\|/).length, 6); // five columns plus the leading/trailing empties
});

// ---- review fixes ---------------------------------------------------------------------------

const MORE = {
  stripe: "sk" + "_live_" + "a1b2c3d4e5f6g7h8i9j0k1l2",
  awsSecret: "aws_secret" + "_access_key = " + "wJalrXUtnFEMI/K7MDENG/bPxRfiCY",
  envFile: "API_KEY" + "=" + "a1b2c3d4e5f6g7h8i9",
  gitlab: "glp" + "at-" + "a".repeat(20),
  npm: "np" + "m_" + "a".repeat(36),
  dbUrl: "postgres://app:" + "hunter2hunter2" + "@db.internal:5432/app",
  jwt: "ey" + "J" + "a".repeat(12) + "." + "b".repeat(12) + "." + "c".repeat(12),
  pgp: "-----BEGIN PGP " + "PRIVATE KEY BLOCK-----",
};

test("secretScan also knows Stripe, AWS secret keys, .env lines, GitLab and npm tokens, DB URLs, JWTs and PGP keys", () => {
  for (const [kind, secret] of Object.entries(MORE)) {
    const found = secretScan(hunk("src/x.js", [`+${secret}`]));
    assert.equal(found.length, 1, kind);
    assert.equal(JSON.stringify(found).includes(secret), false, `${kind} value must not be repeated`);
  }
});

test("secretScan does not flag environment references, empty or short values, or plain URLs", () => {
  const lines = [
    "+API_KEY=${API_KEY}",
    "+API_KEY=",
    "+API_KEY=changeme",
    "+postgres://localhost:5432/db",
    "+see https://example.com/a:b for details",
    "+TOKEN_URL=https://example.com/oauth/token",
  ];
  assert.deepEqual(secretScan(hunk("a.env", lines)), []);
});

test("secretScan reports the commit when it is given git log output", () => {
  const log = `commit:${"a".repeat(40)}\n` + hunk("creds.js", [`+const t = "${FAKE.github}";`]);
  const found = secretScan(log);
  assert.equal(found.length, 1);
  assert.equal(found[0].commit, "aaaaaaa");
});

test("secretScanText flags a secret in free text without repeating it", () => {
  const found = secretScanText(`line one\nevidence: ${FAKE.aws}\n`);
  assert.equal(found.length, 1);
  assert.equal(found[0].line, 2);
  assert.equal(JSON.stringify(found).includes(FAKE.aws), false);
  assert.deepEqual(secretScanText("nothing to see here"), []);
});

test("redactUrl and redact strip credentials from URLs", () => {
  assert.equal(redactUrl("https://user:pw@example.com/a/b.git"), "https://***@example.com/a/b.git");
  assert.equal(redactUrl("git@github.com:a/b.git"), "git@github.com:a/b.git");
  const out = redact("fatal: unable to access 'https://u:p4ss@h/x': boom; also ssh://deploy:key@h2/y");
  assert.equal(out.includes("p4ss"), false);
  assert.equal(out.includes("deploy:key"), false);
  assert.match(out, /https:\/\/\*\*\*@h\/x/);
});

test("ghRepoSlug pins gh to the remote's repository, with the host when it is not github.com", () => {
  assert.equal(ghRepoSlug({ host: "github.com", owner: "a", repo: "b" }), "a/b");
  assert.equal(ghRepoSlug({ host: "git.corp.example", owner: "a", repo: "b" }), "git.corp.example/a/b");
  assert.equal(ghRepoSlug(null), null);
});

test("prListJq keeps only PRs whose head repository belongs to the remote's owner", () => {
  assert.match(prListJq("acme"), /headRepositoryOwner\.login == "acme"/);
  assert.equal(prListJq(null), ".[0].url // empty");
  assert.equal(prListJq('a"b'), ".[0].url // empty"); // never interpolates an odd owner into the filter
});
