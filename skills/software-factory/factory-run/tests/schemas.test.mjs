import { test } from "node:test";
import assert from "node:assert/strict";
import { SCHEMAS, validate } from "../scripts/lib/schemas.mjs";

const goodAnalysis = {
  verdict: "ready",
  risk: "low",
  size: "small",
  assumptions: ["uses node"],
  questions: [],
};

test("validate accepts a good analysis", () => {
  assert.deepEqual(validate(SCHEMAS.analysis, goodAnalysis), []);
  assert.deepEqual(validate(SCHEMAS.analysis, { ...goodAnalysis, verdict: "split", parts: ["a", "b"] }), []);
});

test("validate names each problem in a bad analysis", () => {
  const problems = validate(SCHEMAS.analysis, { verdict: "maybe" }).join("\n");
  assert.match(problems, /verdict/);
  for (const key of ["risk", "size", "assumptions", "questions"]) assert.match(problems, new RegExp(key));
});

test("validate checks types, enums and string lengths", () => {
  assert.ok(validate(SCHEMAS.analysis, { ...goodAnalysis, risk: "extreme" }).length > 0);
  assert.ok(validate(SCHEMAS.analysis, { ...goodAnalysis, assumptions: "not an array" }).length > 0);
  assert.ok(validate(SCHEMAS.analysis, { ...goodAnalysis, assumptions: [1] }).length > 0);
  assert.ok(validate(SCHEMAS.analysis, "a string").length > 0);
  assert.ok(validate(SCHEMAS.analysis, null).length > 0);
  assert.ok(validate(SCHEMAS.analysis, { ...goodAnalysis, parts: ["a", "b", "c", "d", "e", "f"] }).length > 0);
});

test("validate reports nested paths", () => {
  const bad = { scenarios: [{ id: "s1", kind: "public", command: "x", evidence: "y", observed: "z" }] };
  const problems = validate(SCHEMAS.verify, bad);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /scenarios\[0\]\.status/);
});

test("validate enforces minItems on the plan", () => {
  const plan = { packages: [], requirements: [], holdoutCount: 4, testChanges: [] };
  const problems = validate(SCHEMAS.plan, plan).join("\n");
  assert.match(problems, /packages/);
  assert.match(problems, /requirements/);
});

test("every stage schema accepts a minimal good value", () => {
  assert.deepEqual(
    validate(SCHEMAS.plan, {
      packages: [{ id: "p1", title: "t", files: ["a.js"], doneCheck: "npm test" }],
      requirements: [{ id: "r1", scenarios: ["WHEN x THEN y"] }],
      holdoutCount: 3,
      testChanges: [],
    }),
    [],
  );
  assert.deepEqual(validate(SCHEMAS.buildResult, { packageId: "p1", summary: "did it", done: true }), []);
  assert.deepEqual(validate(SCHEMAS.verify, { scenarios: [] }), []);
  assert.deepEqual(validate(SCHEMAS.review, { findings: [] }), []);
});

test("specResult wraps the spec text, the holdouts and a plan", () => {
  const plan = {
    packages: [{ id: "p1", title: "t", files: ["a.js"], doneCheck: "npm test" }],
    requirements: [{ id: "r1", scenarios: ["WHEN x THEN y"] }],
    holdoutCount: 3,
    testChanges: [],
  };
  assert.deepEqual(validate(SCHEMAS.specResult, { specMd: "# s", holdoutMd: "## h", plan }), []);
  const problems = validate(SCHEMAS.specResult, { specMd: "# s", plan: { ...plan, packages: [] } }).join("\n");
  assert.match(problems, /holdoutMd/);
  assert.match(problems, /plan\.packages/);
});
