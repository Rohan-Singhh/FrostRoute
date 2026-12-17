// Small helpers shared by the developer scripts. They call the AWS CLI so every
// script uses exactly the credentials `aws login` set up, with nothing stored here.
import { spawnSync } from "node:child_process";
import { parseArgs } from "node:util";

export const DEFAULT_STACK = "frostroute-dev";
const isWindows = process.platform === "win32";

export function fail(message: string): never {
  console.error(`\n✗ ${message}`);
  process.exit(1);
}

type CliOptions = Record<string, { type: "string" | "boolean" }>;

/**
 * Parses `--name value` flags strictly. Anything unexpected stops the script, because
 * Windows PowerShell 5.1 drops the `--` in `npm run x -- --flag v`, and npm then
 * swallows the flag and passes only its value. Silently ignoring that once skipped a
 * budget and checked the wrong state, so it is now an error with the fix spelled out.
 */
export function cli<T extends CliOptions>(script: string, options: T) {
  try {
    return parseArgs({ options, strict: true, allowPositionals: false }).values;
  } catch (error) {
    const flags = Object.keys(options)
      .map((name) => `--${name}`)
      .join(", ");
    fail(
      `${error instanceof Error ? error.message : String(error)}\n` +
        `  Accepted flags: ${flags}\n` +
        `  In PowerShell, pass flags by calling node directly, e.g.:\n` +
        `    node scripts/${script}.ts --${Object.keys(options)[0]} <value>`,
    );
  }
}

function run(command: string, args: string[]) {
  const result = spawnSync(command, args, { encoding: "utf8" });
  if (result.error) {
    const missing = (result.error as NodeJS.ErrnoException).code === "ENOENT";
    fail(
      missing
        ? `${command} is not installed or not on PATH`
        : result.error.message,
    );
  }
  return result;
}

/** Runs an AWS CLI command and parses its JSON output. */
export function aws(args: string[]): unknown {
  const result = run("aws", [...args, "--output", "json"]);
  if (result.status !== 0) {
    const stderr = result.stderr.trim();
    const hint = /credential|expired|login|token/i.test(stderr)
      ? "\n  Your AWS session may have expired. Run: aws login"
      : "";
    fail(`aws ${args.slice(0, 2).join(" ")} failed:\n  ${stderr}${hint}`);
  }
  return result.stdout.trim() ? JSON.parse(result.stdout) : null;
}

export function region(): string {
  const value = run("aws", ["configure", "get", "region"]).stdout.trim();
  if (!value)
    fail("No AWS region set. Run: aws configure set region ap-southeast-2");
  return value;
}

interface StackDescription {
  Stacks: {
    StackStatus: string;
    Outputs?: { OutputKey: string; OutputValue: string }[];
    Parameters?: { ParameterKey: string; ParameterValue: string }[];
  }[];
}

/** Returns null when the stack does not exist yet. */
export function describeStack(stack: string) {
  const result = run("aws", [
    "cloudformation",
    "describe-stacks",
    "--stack-name",
    stack,
    "--output",
    "json",
  ]);
  if (result.status !== 0) {
    if (/does not exist/.test(result.stderr)) return null;
    fail(`Could not read stack ${stack}:\n  ${result.stderr.trim()}`);
  }
  const stackInfo = (JSON.parse(result.stdout) as StackDescription).Stacks[0];
  if (!stackInfo) return null;
  return {
    status: stackInfo.StackStatus,
    outputs: Object.fromEntries(
      (stackInfo.Outputs ?? []).map((o) => [o.OutputKey, o.OutputValue]),
    ),
    parameters: Object.fromEntries(
      (stackInfo.Parameters ?? []).map((p) => [
        p.ParameterKey,
        p.ParameterValue,
      ]),
    ),
  };
}

export function requireStack(stack: string) {
  const info = describeStack(stack);
  if (!info) fail(`Stack ${stack} does not exist yet. Run: npm run deploy`);
  return info;
}

/** Quotes one argument for cmd.exe when it contains anything beyond safe characters. */
function quoteForCmd(value: string): string {
  return /^[\w./:=@,+-]+$/.test(value)
    ? value
    : `"${value.replace(/"/g, '""')}"`;
}

/**
 * Runs a local tool with live output. npm and sam are .cmd files on Windows, so they
 * need cmd.exe; the command line is built here so every argument is quoted.
 */
export function runInteractive(command: string, args: string[]): void {
  const result = isWindows
    ? spawnSync([command, ...args].map(quoteForCmd).join(" "), {
        stdio: "inherit",
        shell: true,
      })
    : spawnSync(command, args, { stdio: "inherit" });
  if (result.error) fail(`${command} could not start: ${result.error.message}`);
  if (result.status !== 0)
    fail(`${command} ${args[0] ?? ""} exited with ${result.status}`);
}
