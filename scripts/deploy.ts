// Builds the Lambda bundle and deploys the SAM stack after showing who and where.
//   npm run deploy
//   node scripts/deploy.ts --alert-email you@example.com --web-origin https://main.xxxx.amplifyapp.com
// (Pass flags through node directly: PowerShell breaks `npm run deploy -- --flag`.)
// Omitted parameters keep their currently deployed values. Nothing personal is stored in the repo.
import { spawnSync } from "node:child_process";
import {
  DEFAULT_STACK,
  cli,
  aws,
  describeStack,
  fail,
  region,
  runInteractive,
} from "./lib/aws.ts";

const args = cli("deploy", {
  stack: { type: "string" },
  "alert-email": { type: "string" },
  "web-origin": { type: "string" },
});
const stack = args.stack ?? DEFAULT_STACK;
const identity = aws(["sts", "get-caller-identity"]) as {
  Account: string;
  Arn: string;
};
const awsRegion = region();
const existing = describeStack(stack);

const webOrigin = (args["web-origin"] ?? existing?.parameters.WebOrigin ?? "")
  .trim()
  .replace(/\/+$/, "");
if (webOrigin && !/^https:\/\/[A-Za-z0-9.-]+$/.test(webOrigin)) {
  fail(
    `--web-origin must look like https://main.xxxx.amplifyapp.com (got ${webOrigin})`,
  );
}
const alertEmail = (
  args["alert-email"] ??
  existing?.parameters.AlertEmail ??
  ""
).trim();

// The commit being deployed, marked -dirty when the working tree has uncommitted changes.
const git = (args: string[]) =>
  spawnSync("git", args, { encoding: "utf8" }).stdout?.trim() ?? "";
const sha = git(["rev-parse", "--short", "HEAD"]);
const dirty = git(["status", "--porcelain"]) !== "";
const codeVersion = sha ? `git-${sha}${dirty ? "-dirty" : ""}` : "unknown";

console.log(`
Account : ${identity.Account}
Caller  : ${identity.Arn}
Region  : ${awsRegion}
Stack   : ${stack} (${existing ? existing.status : "new"})
CORS    : ${webOrigin || "(no hosted origin yet)"} + http://localhost:5173
Budget  : ${alertEmail ? "US$5 monthly alert to the given email" : "skipped (no --alert-email)"}
Code    : ${codeVersion}
`);

runInteractive("npm", ["run", "build:api"]);

const overrides = [
  webOrigin && `WebOrigin=${webOrigin}`,
  alertEmail && `AlertEmail=${alertEmail}`,
  `CodeVersion=${codeVersion}`,
].filter(Boolean) as string[];

runInteractive("sam", [
  "deploy",
  "--template-file",
  "infra/template.yaml",
  "--stack-name",
  stack,
  "--region",
  awsRegion,
  "--capabilities",
  "CAPABILITY_IAM",
  "--resolve-s3",
  "--s3-prefix",
  stack,
  "--confirm-changeset",
  "--no-fail-on-empty-changeset",
  "--tags",
  "project=frostroute",
  ...(overrides.length ? ["--parameter-overrides", ...overrides] : []),
]);

const outputs = describeStack(stack)?.outputs ?? {};
console.log(`
Deployed ${stack}.
  API URL : ${outputs.ApiUrl ?? "?"}
  Table   : ${outputs.TableName ?? "?"}
  Logs    : ${outputs.LogGroupName ?? "?"}
Next: npm run smoke (on a brand-new stack, run npm run seed first)
`);
