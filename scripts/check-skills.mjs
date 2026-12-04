#!/usr/bin/env node
// Dependency-free checks for agent-garage. Run: node scripts/check-skills.mjs
// See CATEGORIES.md ("Checks run on every change") for what each check means.
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const errors = [];
const fail = (msg) => errors.push(msg);

const UNPUBLISHED = new Set(["in-progress", "deprecated"]);

function dirs(path) {
  if (!existsSync(path)) return [];
  return readdirSync(path, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
}

const unquote = (v) => v.trim().replace(/^["']|["']$/g, "");

// Reads the simple frontmatter shape used here: top-level `key: value`
// lines plus one nested block (`metadata:`) indented by spaces.
function frontmatter(text) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return null;
  const data = {};
  let block = null;
  for (const line of m[1].split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const top = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (top) {
      if (top[2].trim() === "") {
        block = top[1];
        data[block] = {};
      } else {
        block = null;
        data[top[1]] = unquote(top[2]);
      }
      continue;
    }
    const nested = line.match(/^\s+([A-Za-z0-9_-]+):\s*(.*)$/);
    if (nested && block) data[block][nested[1]] = unquote(nested[2]);
  }
  return data;
}

// Allowed categories come from the table in CATEGORIES.md.
const categoriesDoc = readFileSync(join(root, "CATEGORIES.md"), "utf8");
const allowed = new Set([...categoriesDoc.matchAll(/^\| `([a-z-]+)` \|/gm)].map((m) => m[1]));
if (allowed.size === 0) fail("CATEGORIES.md: no categories found in its table");

const readme = readFileSync(join(root, "README.md"), "utf8");
const published = []; // { name, path }
const seen = new Map();

for (const category of dirs(join(root, "skills"))) {
  const isUnpublished = UNPUBLISHED.has(category);
  if (!isUnpublished && !allowed.has(category)) {
    fail(`skills/${category}: category is not listed in CATEGORIES.md`);
  }
  for (const skill of dirs(join(root, "skills", category))) {
    const rel = `skills/${category}/${skill}`;
    const file = join(root, rel, "SKILL.md");
    if (!existsSync(file)) {
      fail(`${rel}: missing SKILL.md`);
      continue;
    }
    const fm = frontmatter(readFileSync(file, "utf8"));
    if (!fm) {
      fail(`${rel}/SKILL.md: no frontmatter block`);
      continue;
    }
    const { name, description } = fm;
    if (!name) fail(`${rel}/SKILL.md: missing name`);
    else {
      if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name) || name.length > 64)
        fail(`${rel}/SKILL.md: name "${name}" must be lowercase letters, digits and single hyphens, at most 64 characters`);
      if (name !== skill) fail(`${rel}/SKILL.md: name "${name}" must equal the folder name "${skill}"`);
      if (seen.has(name)) fail(`${rel}/SKILL.md: name "${name}" is also used by ${seen.get(name)}`);
      seen.set(name, rel);
    }
    if (!description) fail(`${rel}/SKILL.md: missing description`);
    else if (description.length > 1024)
      fail(`${rel}/SKILL.md: description is ${description.length} characters, the limit is 1024`);
    if (!isUnpublished) {
      if (fm.metadata?.category !== category)
        fail(`${rel}/SKILL.md: metadata.category must be "${category}"`);
      if (name && !readme.includes("`" + name + "`")) fail(`README.md: skill \`${name}\` is not listed`);
      published.push({ name, path: `./${rel}` });
    }
  }
}

// plugin.json must list exactly the published skills.
const plugin = JSON.parse(readFileSync(join(root, ".claude-plugin/plugin.json"), "utf8"));
const listed = new Set(plugin.skills ?? []);
const expected = new Set(published.map((s) => s.path));
for (const p of expected) if (!listed.has(p)) fail(`.claude-plugin/plugin.json: missing ${p}`);
for (const p of listed) {
  if (!expected.has(p)) fail(`.claude-plugin/plugin.json: lists ${p}, which is not a published skill`);
}

// Every mod has a manifest, a marketplace entry and a README row; every non-root entry points at a real folder.
const market = JSON.parse(readFileSync(join(root, ".claude-plugin/marketplace.json"), "utf8"));
const sources = new Set((market.plugins ?? []).map((p) => p.source));
for (const mod of dirs(join(root, "mods"))) {
  if (!existsSync(join(root, "mods", mod, ".claude-plugin/plugin.json")))
    fail(`mods/${mod}: missing .claude-plugin/plugin.json`);
  if (!sources.has(`./mods/${mod}`)) fail(`.claude-plugin/marketplace.json: missing entry for ./mods/${mod}`);
  if (!readme.includes("`" + mod + "`")) fail(`README.md: mod \`${mod}\` is not listed`);
}
for (const source of sources) {
  if (source !== "./" && !existsSync(join(root, source))) fail(`.claude-plugin/marketplace.json: ${source} does not exist`);
}

if (errors.length) {
  console.error(errors.join("\n"));
  console.error(`\n${errors.length} problem(s) found.`);
  process.exit(1);
}
console.log(`OK: ${published.length} published skills, ${dirs(join(root, "mods")).length} mod(s), ${allowed.size} categories.`);
