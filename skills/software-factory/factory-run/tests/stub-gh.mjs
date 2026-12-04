// A stand-in for the `gh` CLI. Records its arguments and answers from environment variables.
import { appendFileSync } from "node:fs";

const args = process.argv.slice(2);
if (process.env.STUB_GH_LOG) appendFileSync(process.env.STUB_GH_LOG, JSON.stringify(args) + "\n");
const [a, b] = args;

if (a === "auth") process.exit(process.env.STUB_GH_AUTH === "fail" ? 1 : 0);
if (a === "api") console.log(process.env.STUB_GH_USER ?? "stub-user");
else if (a === "repo") console.log(process.env.STUB_GH_DEFAULT_BRANCH ?? "");
else if (a === "pr" && b === "list") {
  if (process.env.STUB_GH_EXISTING_PR) console.log(process.env.STUB_GH_EXISTING_PR);
} else if (a === "pr" && b === "create") {
  if (process.env.STUB_GH_CREATE === "fail") {
    console.error("GraphQL: something went wrong");
    process.exit(1);
  }
  console.log("https://github.com/acme/widgets/pull/7");
}
