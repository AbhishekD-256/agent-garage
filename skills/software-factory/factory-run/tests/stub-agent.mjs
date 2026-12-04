// A scripted stand-in for `claude -p`, used by tests and selectable through config agent.command.
// Usage: node stub-agent.mjs <stage>   (request JSON on stdin; behaviour from STUB_SCRIPT)
import { readFileSync, writeFileSync, mkdirSync, rmSync, appendFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";

const stage = process.argv[2];
const request = JSON.parse(readFileSync(0, "utf8"));
const script = JSON.parse(readFileSync(process.env.STUB_SCRIPT, "utf8"));

if (process.env.STUB_LOG) appendFileSync(process.env.STUB_LOG, JSON.stringify({ stage, ...request }) + "\n");

let index = 0;
if (process.env.STUB_COUNTER) {
  const file = join(process.env.STUB_COUNTER, stage);
  try {
    index = parseInt(readFileSync(file, "utf8"), 10);
  } catch {
    index = 0;
  }
  writeFileSync(file, String(index + 1));
}

let response = script[stage] ?? {};
if (Array.isArray(response)) response = response[Math.min(index, response.length - 1)];

for (const action of response.actions ?? []) {
  if (action.write) {
    const p = join(request.cwd, action.write.path);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, action.write.content);
  } else if (action.delete) {
    rmSync(join(request.cwd, action.delete), { force: true });
  } else if (action.sh) {
    spawnSync(action.sh[0], action.sh.slice(1), { cwd: request.cwd });
  } else if (action.raw !== undefined) {
    process.stdout.write(action.raw);
    process.exit(0);
  } else if (action.hang) {
    if (process.env.STUB_PIDFILE) writeFileSync(process.env.STUB_PIDFILE, String(process.pid));
    await new Promise((r) => setTimeout(r, 30_000)); // long enough to be "hung", short enough to clean itself up
    process.exit(1);
  } else if (action.exit !== undefined) {
    process.exit(action.exit);
  }
}

const out = { type: "result", result: "ok", session_id: "stub" };
if ("cost" in response ? response.cost !== null : true) out.total_cost_usd = response.cost ?? 0.01;
if (response.structured_output !== "omit") out.structured_output = response.structured_output;
process.stdout.write(JSON.stringify(out));
