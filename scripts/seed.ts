// Writes (or removes) the one harmless version record that GET /health reads.
//   npm run seed                 version = current git commit
//   npm run seed -- --version demo-1
//   npm run seed -- --remove     makes /health report "unavailable"
import { spawnSync } from "node:child_process";
import { VersionRecordSchema } from "../packages/contracts/src/index.ts";
import {
  DEFAULT_STACK,
  arg,
  aws,
  fail,
  flag,
  requireStack,
} from "./lib/aws.ts";

const stack = arg("--stack") ?? DEFAULT_STACK;
const table = requireStack(stack).outputs.TableName;
if (!table) fail(`Stack ${stack} has no TableName output`);
const key = { PK: { S: "SYSTEM" }, SK: { S: "VERSION" } };

if (flag("--remove")) {
  aws([
    "dynamodb",
    "delete-item",
    "--table-name",
    table,
    "--key",
    JSON.stringify(key),
  ]);
  console.log(
    `Removed the version record from ${table}. /health now reports unavailable.`,
  );
  process.exit(0);
}

const gitSha = spawnSync("git", ["rev-parse", "--short", "HEAD"], {
  encoding: "utf8",
}).stdout?.trim();
const record = VersionRecordSchema.parse({
  version: arg("--version") ?? (gitSha ? `git-${gitSha}` : "manual"),
  seededAt: new Date().toISOString(),
});

aws([
  "dynamodb",
  "put-item",
  "--table-name",
  table,
  "--item",
  JSON.stringify({
    ...key,
    version: { S: record.version },
    seededAt: { S: record.seededAt },
  }),
]);
console.log(`Seeded ${table}: version ${record.version} at ${record.seededAt}`);
