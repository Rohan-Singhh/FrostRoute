// Checks the deployed API end to end. Exits non-zero on any failure.
//   npm run smoke                          expects a seeded, healthy API
//   node scripts/smoke.ts --expect unavailable  expects the explicit missing-record state
//   node scripts/smoke.ts --url https://...     skips the stack lookup
// Each run creates one demo run, which counts toward the daily run limit.
import {
  ApiErrorSchema,
  CreatedRunSchema,
  HealthSchema,
  RUN_TOKEN_HEADER,
  RunViewSchema,
} from "../packages/contracts/src/index.ts";
import { DEFAULT_STACK, cli, fail, requireStack } from "./lib/aws.ts";

const args = cli("smoke", {
  expect: { type: "string" },
  url: { type: "string" },
  stack: { type: "string" },
});
const expect = args.expect ?? "ok";
if (expect !== "ok" && expect !== "unavailable") {
  fail("--expect must be ok or unavailable");
}

let apiUrl = args.url ?? process.env.FROSTROUTE_API_URL;
let webOrigin: string | undefined;
if (!apiUrl) {
  const stack = requireStack(args.stack ?? DEFAULT_STACK);
  apiUrl = stack.outputs.ApiUrl;
  webOrigin = stack.parameters.WebOrigin || undefined;
}
if (!apiUrl) fail("No API URL found");
apiUrl = apiUrl.replace(/\/+$/, "");

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  console.log(`${ok ? "✓" : "✗"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures += 1;
}

async function get(
  path: string,
  origin?: string,
  headers: Record<string, string> = {},
) {
  const response = await fetch(apiUrl + path, {
    headers: { ...headers, ...(origin ? { origin } : {}) },
    signal: AbortSignal.timeout(10_000),
  });
  const body: unknown = await response.json().catch(() => null);
  return { response, body };
}

console.log(`Smoke testing ${apiUrl}\n`);

const health = await get("/health");
const parsed = HealthSchema.safeParse(health.body);
check("GET /health matches the contract", parsed.success);
if (parsed.success) {
  const h = parsed.data;
  if (expect === "ok") {
    check(
      "status is ok (200)",
      health.response.status === 200 && h.status === "ok",
      h.status === "ok" ? `version ${h.version}` : `reason ${h.reason}`,
    );
  } else {
    check(
      "status is unavailable (503)",
      health.response.status === 503 && h.status === "unavailable",
      h.status === "unavailable" ? h.reason : "record is present",
    );
  }
  check("served from DynamoDB", h.storage === "dynamodb", h.storage);
  check(
    "x-request-id header matches body",
    health.response.headers.get("x-request-id") === h.requestId,
    h.requestId,
  );
}

const missing = await get("/does-not-exist");
check(
  "unknown path returns 404 JSON",
  missing.response.status === 404 &&
    ApiErrorSchema.safeParse(missing.body).success,
);

const local = await get("/health", "http://localhost:5173");
check(
  "CORS allows http://localhost:5173",
  local.response.headers.get("access-control-allow-origin") ===
    "http://localhost:5173",
);

const evil = await get("/health", "https://not-frostroute.example");
check(
  "CORS rejects other origins",
  evil.response.headers.get("access-control-allow-origin") === null,
);

if (webOrigin) {
  const hosted = await get("/health", webOrigin);
  check(
    `CORS allows ${webOrigin}`,
    hosted.response.headers.get("access-control-allow-origin") === webOrigin,
  );
} else {
  console.log("- hosted origin not configured yet (deploy with --web-origin)");
}

// Runs: creates one real run (counts toward the daily run limit; expires in 24 h).
const created = await fetch(apiUrl + "/runs", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ fixture: "winter-corridor" }),
  signal: AbortSignal.timeout(10_000),
});
const createdBody = CreatedRunSchema.safeParse(
  await created.json().catch(() => null),
);
check(
  "POST /runs creates a run (201)",
  created.status === 201 && createdBody.success,
);
if (createdBody.success) {
  const { token, run } = createdBody.data;
  const path = `/runs/${run.runId}`;
  const own = await get(path, undefined, { [RUN_TOKEN_HEADER]: token });
  const view = RunViewSchema.safeParse(own.body);
  check(
    "GET /runs/{id} with its token returns the run",
    own.response.status === 200 &&
      view.success &&
      view.data.runId === run.runId,
    view.success ? `total units ${view.data.inventory[0]?.total}` : "",
  );
  const noToken = await get(path);
  check("missing token is rejected (401)", noToken.response.status === 401);
  const wrong = await get(path, undefined, {
    [RUN_TOKEN_HEADER]: "x".repeat(43),
  });
  check("wrong token is rejected (403)", wrong.response.status === 403);
}

const badFixture = await fetch(apiUrl + "/runs", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ fixture: "../etc/passwd" }),
  signal: AbortSignal.timeout(10_000),
});
check("unknown fixture is rejected (400)", badFixture.status === 400);

// Browsers send a preflight before POST /runs (JSON body) and GET /runs/{id}
// (token header). It must be a 2xx with the CORS headers, or the browser blocks the call.
async function preflight(
  path: string,
  method: string,
  header: string,
  origin: string,
) {
  const response = await fetch(apiUrl + path, {
    method: "OPTIONS",
    headers: {
      origin,
      "access-control-request-method": method,
      "access-control-request-headers": header,
    },
    signal: AbortSignal.timeout(10_000),
  });
  const allowOrigin = response.headers.get("access-control-allow-origin");
  const allowHeaders = (
    response.headers.get("access-control-allow-headers") ?? ""
  ).toLowerCase();
  return {
    ok: response.ok,
    status: response.status,
    allowOrigin,
    allowHeaders,
  };
}

const browserOrigin = webOrigin ?? "http://localhost:5173";
const sampleRun = "/runs/00000000-0000-4000-8000-000000000000";
for (const [path, method, header] of [
  ["/runs", "POST", "content-type"],
  [sampleRun, "GET", RUN_TOKEN_HEADER],
] as const) {
  const p = await preflight(path, method, header, browserOrigin);
  check(
    `preflight ${method} ${path === "/runs" ? "/runs" : "/runs/{id}"} from ${browserOrigin}`,
    p.ok && p.allowOrigin === browserOrigin && p.allowHeaders.includes(header),
    `HTTP ${p.status}, allows ${p.allowHeaders || "no headers"}`,
  );
}
const foreign = await preflight(
  "/runs",
  "POST",
  "content-type",
  "https://not-frostroute.example",
);
check(
  "preflight from other origins gets no CORS grant",
  foreign.allowOrigin === null,
);

if (failures) fail(`${failures} check(s) failed`);
console.log("\nAll smoke checks passed.");
