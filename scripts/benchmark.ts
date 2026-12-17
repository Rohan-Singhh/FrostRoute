// Benchmarks recovery policies on seeded fog scenarios over the simulated day.
//   npm run benchmark -- --runs 100 --seed 17
//   node scripts/benchmark.ts --runs 100 --seed 17      (Windows PowerShell 5.1 drops the --)
//   node scripts/benchmark.ts --runs 100 --seed 17 --out results.json
// Every scenario runs through waiting, fastest feasible routing and network
// recovery from the same state, fog and permissions; see docs/results.md.
// Nothing is sent anywhere: the benchmark runs the engine locally.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { performance } from "node:perf_hooks";
import esbuild from "esbuild";
import type * as Lib from "./lib/benchmark.ts";

const { values } = parseArgs({
  options: {
    runs: { type: "string", default: "100" },
    seed: { type: "string", default: "17" },
    out: { type: "string" },
  },
  strict: true,
  allowPositionals: false,
});

const runs = Number(values.runs);
const seed = Number(values.seed);
if (!Number.isInteger(runs) || runs < 1 || runs > 100_000) {
  console.error("--runs must be a whole number from 1 to 100000");
  process.exit(2);
}
if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) {
  console.error("--seed must be a whole number from 0 to 4294967295");
  process.exit(2);
}

const git = (...args: string[]) =>
  spawnSync("git", args, { encoding: "utf8" }).stdout?.trim() ?? "";
const commit = git("rev-parse", "HEAD") || "unknown";
const dirty = git("status", "--porcelain").length > 0;

// The engine is written for bundlers (imports without extensions), so the
// benchmark library is bundled with the same esbuild the Lambda build uses.
const dir = mkdtempSync(join(tmpdir(), "frostroute-benchmark-"));
try {
  const outfile = join(dir, "benchmark.mjs");
  await esbuild.build({
    entryPoints: [join(import.meta.dirname, "lib", "benchmark.ts")],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    outfile,
    logLevel: "error",
  });
  const lib = (await import(pathToFileURL(outfile).href)) as typeof Lib;

  const started = performance.now();
  const result = lib.runBenchmark({
    runs,
    seed,
    now: () => performance.now(),
    onScenario: (done) => {
      if (process.stderr.isTTY && (done % 10 === 0 || done === runs)) {
        process.stderr.write(`\r${done}/${runs} scenarios`);
      }
    },
  });
  if (process.stderr.isTTY) process.stderr.write("\n");
  const elapsedSeconds = (performance.now() - started) / 1000;

  const command = `node scripts/benchmark.ts --runs ${runs} --seed ${seed}`;
  console.log(
    lib.formatReport(result, { command, commit, dirty, elapsedSeconds }),
  );
  if (values.out) {
    writeFileSync(
      values.out,
      JSON.stringify(
        { command, commit, dirty, elapsedSeconds, ...result },
        null,
        2,
      ) + "\n",
    );
    console.log(`\nWrote ${values.out}`);
  }
  if (result.counts.failures > 0) process.exitCode = 1;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
