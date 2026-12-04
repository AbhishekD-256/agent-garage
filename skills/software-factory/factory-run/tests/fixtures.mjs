// Scripted stub-agent responses shared by the pipeline tests.
export const TEST_HEADER = 'import { test } from "node:test";\nimport assert from "node:assert/strict";\n';
export const OLD_TEST = `${TEST_HEADER}test("old", () => assert.equal(1, 1));\n`;
export const BAD_TEST = `${TEST_HEADER}test("red", () => assert.equal(1, 2));\n`;
export const GREET_TEST = `${TEST_HEADER}import { greet } from "../greet.mjs";\ntest("greet", () => assert.equal(greet("a"), "hi a"));\n`;

export const analysis = { verdict: "ready", risk: "low", size: "small", assumptions: ["plain node"], questions: [] };
export const holdoutMd =
  "# Holdouts\n\n## R1: empty name\nHOLDOUT-SECRET-ALPHA greet with an empty string\n\n" +
  "## R1: unicode name\nHOLDOUT-SECRET-BETA\n\n## R1: long name\nHOLDOUT-SECRET-GAMMA\n";
export const plan = {
  packages: [{ id: "p1", title: "greet", files: ["greet.mjs", "tests/greet.test.mjs"], doneCheck: "node --test" }],
  requirements: [{ id: "R1", scenarios: ["WHEN greet('a') THEN 'hi a'"] }],
  holdoutCount: 3,
  testChanges: [],
};
export const specResult = { specMd: "# Spec\n\nR1: greet(name) returns 'hi ' + name\n", holdoutMd, plan };
export const buildOk = {
  structured_output: { packageId: "p1", summary: "implemented greet", done: true },
  actions: [
    { write: { path: "greet.mjs", content: 'export const greet = (n) => "hi " + n;\n' } },
    { write: { path: "tests/greet.test.mjs", content: GREET_TEST } },
  ],
};
export const scenario = (id, kind, over = {}) => ({
  id,
  kind,
  status: "pass",
  command: `node greet.mjs ${id}`,
  evidence: "hi a",
  observed: "printed hi a",
  ...over,
});
export const verifyWith = (over = {}) => ({
  structured_output: {
    scenarios: [scenario("S1", "public", over.S1), scenario("H1", "holdout", over.H1), scenario("H2", "holdout"), scenario("H3", "holdout")],
  },
});
export const script = (over = {}) => ({
  analyse: { structured_output: analysis },
  spec: { structured_output: specResult },
  build: buildOk,
  verify: verifyWith(),
  review: { structured_output: { findings: [] } },
  ...over,
});
