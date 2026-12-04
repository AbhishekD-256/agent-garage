// Output schemas for each agent stage, and a small validator for the subset of JSON Schema used here
// (type, enum, required, properties, items, minItems, maxItems, minLength). The same schemas are
// passed to `claude --json-schema`; the factory still validates every result itself.

const str = { type: "string" };
const strings = { type: "array", items: str };

export const SCHEMAS = {
  analysis: {
    type: "object",
    required: ["verdict", "risk", "size", "assumptions", "questions"],
    properties: {
      verdict: { enum: ["ready", "needs-info", "split", "reject"] },
      risk: { enum: ["low", "medium", "high"] },
      size: { enum: ["small", "medium", "large"] },
      assumptions: strings,
      questions: strings,
      parts: { type: "array", items: { type: "string", minLength: 1 }, maxItems: 5 },
    },
  },
  plan: {
    type: "object",
    required: ["packages", "requirements", "holdoutCount", "testChanges"],
    properties: {
      packages: {
        type: "array",
        minItems: 1,
        items: {
          type: "object",
          required: ["id", "title", "files", "doneCheck"],
          properties: { id: str, title: str, files: strings, doneCheck: str },
        },
      },
      requirements: {
        type: "array",
        minItems: 1,
        items: { type: "object", required: ["id", "scenarios"], properties: { id: str, scenarios: strings } },
      },
      holdoutCount: { type: "integer" },
      testChanges: strings,
      verifyCommands: { type: "object", properties: { test: str, lint: str, build: str } },
    },
  },
  // The spec stage returns its documents; the script writes spec.md, plan.json and the holdout file.
  specResult: {
    type: "object",
    required: ["specMd", "holdoutMd", "plan"],
    properties: { specMd: str, holdoutMd: str, plan: null },
  },
  buildResult: {
    type: "object",
    required: ["packageId", "summary", "done"],
    properties: { packageId: str, summary: str, done: { type: "boolean" } },
  },
  verify: {
    type: "object",
    required: ["scenarios"],
    properties: {
      scenarios: {
        type: "array",
        items: {
          type: "object",
          required: ["id", "kind", "status", "command", "evidence", "observed"],
          properties: {
            id: str,
            kind: { enum: ["public", "holdout"] },
            status: { enum: ["pass", "fail", "unverifiable"] },
            command: str,
            evidence: str,
            observed: str,
          },
        },
      },
    },
  },
  review: {
    type: "object",
    required: ["findings"],
    properties: {
      findings: {
        type: "array",
        items: {
          type: "object",
          required: ["severity", "file", "claim", "fix"],
          properties: { severity: { enum: ["blocker", "major", "minor"] }, file: str, claim: str, fix: str },
        },
      },
    },
  },
};

SCHEMAS.specResult.properties.plan = SCHEMAS.plan;

function typeOf(v) {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  return typeof v;
}

function matchesType(type, v) {
  if (type === "integer") return Number.isInteger(v);
  return typeOf(v) === type;
}

// Returns a list of problems; an empty list means the value is valid.
export function validate(schema, value, path = "") {
  const here = path || "value";
  const problems = [];
  if (schema.type && !matchesType(schema.type, value)) {
    return [`${here}: expected ${schema.type}, got ${typeOf(value)}`];
  }
  if (schema.enum && !schema.enum.includes(value)) {
    problems.push(`${here}: must be one of ${schema.enum.join(", ")}`);
  }
  if (typeof value === "string" && schema.minLength && value.length < schema.minLength) {
    problems.push(`${here}: must not be empty`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      problems.push(`${here}: needs at least ${schema.minItems} item(s)`);
    }
    if (schema.maxItems !== undefined && value.length > schema.maxItems) {
      problems.push(`${here}: allows at most ${schema.maxItems} item(s)`);
    }
    if (schema.items) {
      value.forEach((item, i) => problems.push(...validate(schema.items, item, `${path}[${i}]`)));
    }
  }
  if (typeOf(value) === "object") {
    for (const key of schema.required ?? []) {
      if (!(key in value)) problems.push(`${path ? path + "." : ""}${key}: required`);
    }
    for (const [key, sub] of Object.entries(schema.properties ?? {})) {
      if (key in value) problems.push(...validate(sub, value[key], path ? `${path}.${key}` : key));
    }
  }
  return problems;
}
