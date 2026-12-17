// Checks the deployed API end to end. Exits non-zero on any failure.
//   npm run smoke                          expects a seeded, healthy API
//   node scripts/smoke.ts --expect unavailable  expects the explicit missing-record state
//   node scripts/smoke.ts --url https://...     skips the stack lookup
import {
  ApiErrorSchema,
  HealthSchema,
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

async function get(path: string, origin?: string) {
  const response = await fetch(apiUrl + path, {
    headers: origin ? { origin } : {},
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

if (failures) fail(`${failures} check(s) failed`);
console.log("\nAll smoke checks passed.");
