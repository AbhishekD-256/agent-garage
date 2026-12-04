import { test } from "node:test";
import assert from "node:assert/strict";
import { checkSpec } from "../scripts/lib/checks.mjs";

const holdout = (n) => "# Holdouts\n\n" + Array.from({ length: n }, (_, i) => `## H${i + 1}\nWHEN a THEN b\n`).join("\n");

function good(over = {}) {
  return {
    specMd: "# Spec\nR1: do the thing",
    plan: {
      packages: [{ id: "p1", title: "t", files: ["src/a.js"], doneCheck: "npm test" }],
      requirements: [{ id: "R1", scenarios: ["WHEN x THEN y"] }],
      holdoutCount: 3,
      testChanges: [],
    },
    holdoutMd: holdout(3),
    configTest: "npm test",
    ...over,
  };
}

test("checkSpec passes a well-formed spec", () => {
  assert.deepEqual(checkSpec(good()), []);
});

test("checkSpec fails when a requirement has no scenario and names its id", () => {
  const s = good();
  s.plan.requirements = [{ id: "R7", scenarios: [] }];
  assert.match(checkSpec(s).join("\n"), /R7/);
});

test("checkSpec fails when holdoutCount is not 3 to 8", () => {
  for (const n of [2, 9]) {
    const s = good({ holdoutMd: holdout(n) });
    s.plan.holdoutCount = n;
    assert.match(checkSpec(s).join("\n"), /holdoutCount/);
  }
  const ok = good({ holdoutMd: holdout(8) });
  ok.plan.holdoutCount = 8;
  assert.deepEqual(checkSpec(ok), []);
});

test("checkSpec fails when the holdout file has a different number of sections than holdoutCount", () => {
  assert.match(checkSpec(good({ holdoutMd: holdout(2) })).join("\n"), /holdout/i);
  assert.match(checkSpec(good({ holdoutMd: holdout(5) })).join("\n"), /holdout/i);
});

test("checkSpec fails when a package lists no files or no doneCheck and names its id", () => {
  const s = good();
  s.plan.packages = [
    { id: "pkgA", title: "t", files: [], doneCheck: "x" },
    { id: "pkgB", title: "t", files: ["a"], doneCheck: "" },
  ];
  const problems = checkSpec(s).join("\n");
  assert.match(problems, /pkgA/);
  assert.match(problems, /pkgB/);
});

test("checkSpec fails on an empty spec.md", () => {
  assert.match(checkSpec(good({ specMd: "  \n" })).join("\n"), /spec\.md/);
});

test("checkSpec requires verifyCommands.test when the config has no test command", () => {
  const s = good({ configTest: null });
  assert.match(checkSpec(s).join("\n"), /test command/);
  s.plan.verifyCommands = { test: "node --test" };
  assert.deepEqual(checkSpec(s), []);
});

test("checkSpec rejects a proposed test command that cannot fail", () => {
  for (const cmd of [" ", "true", ":", "exit 0", "echo ok", "echo 'tests pass'"]) {
    const s = good({ configTest: null });
    s.plan.verifyCommands = { test: cmd };
    assert.match(checkSpec(s).join("\n"), /test command/, `should reject: "${cmd}"`);
  }
  const ok = good({ configTest: null });
  ok.plan.verifyCommands = { test: "node --test" };
  assert.deepEqual(checkSpec(ok), []);
});
