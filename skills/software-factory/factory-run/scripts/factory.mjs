#!/usr/bin/env node
// factory: a local software factory. Run it in the root of the project you want to build in.
import { readFileSync } from "node:fs";
import { FactoryError } from "./lib/errors.mjs";
import { initProject, assertInitialised } from "./lib/config.mjs";
import { addTask, releaseLock } from "./lib/state.mjs";
import { killAgents } from "./lib/agent.mjs";
import { runQueue, statusText, unblock, approve, logText, clearBreaker, reship } from "./lib/run.mjs";

const USAGE = `usage: factory <command> [args]

  init                      set up .factory/ in this project (creates a git repo in an empty folder)
  add "<idea>"              queue a task from plain words
  add -f <spec.md>          queue a task from a spec file you wrote
  run [<task-id>]           work the queue until it is empty, blocked, or out of budget
  status [<task-id>]        show tasks, their stage, cost, and why any are blocked
  unblock <task-id>         put a blocked task back in the queue
  unblock --breaker         clear a tripped circuit breaker
  approve <task-id>         release a task that is waiting at a gate
  ship <task-id>            open the PR for a finished task (needs ship.enabled in the config)
  log <task-id>             print a task's stage log`;

class UsageError extends Error {}

const liveNote = (m) => console.log(`  ${m}`);

function printRun(r) {
  console.log(`Finished: ${r.stoppedBy === "empty" ? "queue is empty" : `stopped by ${r.stoppedBy}`}.`);
  if (r.done.length) console.log(`  done:    ${r.done.join(", ")}`);
  if (r.blocked.length) console.log(`  blocked: ${r.blocked.join(", ")}  (see \`factory status\`)`);
  for (const n of [...r.notes, ...r.warnings]) console.log(`  note:    ${n}`);
}
const needs = (value, what) => {
  if (!value) throw new UsageError(`missing ${what}`);
  return value;
};

async function main(argv) {
  const [command, ...args] = argv;
  const repo = process.cwd();
  switch (command) {
    case "init": {
      const { created } = initProject(repo);
      console.log(created.length ? `Set up: ${created.join(", ")}` : "Already set up.");
      console.log("Next: edit .factory/factory.json if the detected test commands are wrong, then `factory add \"<idea>\"`.");
      return;
    }
    case "add": {
      let text;
      let kind = "idea";
      if (args[0] === "-f") {
        const path = needs(args[1], "a spec file after -f");
        try {
          text = readFileSync(path, "utf8");
        } catch (e) {
          throw new FactoryError("bad_file", `cannot read ${path}: ${e.message}`);
        }
        kind = "spec";
      } else {
        text = args.join(" ");
      }
      needs(text.trim(), "the task text");
      assertInitialised(repo);
      console.log(`Queued ${addTask(repo, { text, kind }).id}`);
      return;
    }
    case "run": {
      // Ctrl-C must stop the agent too, or it keeps editing and spending with nobody watching.
      const stop = (code) => {
        killAgents();
        releaseLock(repo);
        process.exit(code);
      };
      process.once("SIGINT", () => stop(130));
      process.once("SIGTERM", () => stop(143));
      process.on("exit", killAgents);
      printRun(await runQueue(repo, { taskId: args[0], onNote: liveNote }));
      return;
    }
    case "status":
      console.log(statusText(repo, args[0]));
      return;
    case "unblock":
      if (args[0] === "--breaker") {
        clearBreaker(repo);
        console.log("Circuit breaker cleared.");
      } else {
        unblock(repo, needs(args[0], "a task id"));
        console.log(`${args[0]} is queued again.`);
      }
      return;
    case "approve":
      approve(repo, needs(args[0], "a task id"));
      console.log(`${args[0]} approved and queued.`);
      return;
    case "ship":
      printRun(await reship(repo, needs(args[0], "a task id"), { onNote: liveNote }));
      return;
    case "log":
      process.stdout.write(logText(repo, needs(args[0], "a task id")));
      return;
    default:
      throw new UsageError(command ? `unknown command "${command}"` : "no command given");
  }
}

main(process.argv.slice(2)).catch((e) => {
  if (e instanceof UsageError) {
    console.error(`factory: ${e.message}\n${USAGE}`);
    process.exit(2);
  }
  console.error(e instanceof FactoryError ? `factory: ${e.message}` : e);
  process.exit(1);
});
