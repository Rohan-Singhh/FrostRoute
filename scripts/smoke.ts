// Checks the deployed API end to end. Exits non-zero on any failure.
//   npm run smoke                          expects a seeded, healthy API
//   node scripts/smoke.ts --expect unavailable  expects the explicit missing-record state
//   node scripts/smoke.ts --url https://...     skips the stack lookup
// Each run creates one demo run, which counts toward the daily run limit.
import {
  ApiErrorSchema,
  ApprovalRefusalSchema,
  ApprovalResultSchema,
  CreatedRunSchema,
  HealthSchema,
  PlanProposalSchema,
  RUN_TOKEN_HEADER,
  RunViewSchema,
} from "../packages/contracts/src/index.ts";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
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

/** Paths whose changes need `npm run deploy`. Web-only and docs changes do not. */
const API_PATHS = [
  "apps/api",
  "packages",
  "infra",
  "data",
  "package.json",
  "package-lock.json",
];

/**
 * deploy.ts stamps the Lambda with git-<sha>[-dirty]. The deployed code is
 * current when nothing under API_PATHS changed between that commit and HEAD.
 * Returns null when there is no git checkout to compare with.
 */
function deployedCodeCheck(
  build: string,
): { ok: boolean; detail: string } | null {
  const git = (args: string[]) => spawnSync("git", args, { encoding: "utf8" });
  const head = git(["rev-parse", "--short", "HEAD"]).stdout?.trim();
  if (!head) return null;
  const stamp = /^git-([0-9a-f]{7,40})(-dirty)?$/.exec(build);
  if (!stamp) {
    return {
      ok: false,
      detail: `deployed ${build}, not a git build (run npm run deploy)`,
    };
  }
  const [, sha, dirty] = stamp;
  if (dirty) {
    return {
      ok: false,
      detail: `deployed ${build} from uncommitted changes (commit, then npm run deploy)`,
    };
  }
  if (sha === head)
    return { ok: true, detail: `deployed ${build} = local HEAD` };
  const diff = git(["diff", "--quiet", sha!, "HEAD", "--", ...API_PATHS]);
  if (diff.status === 0) {
    return {
      ok: true,
      detail: `deployed ${build}; commits since then do not touch the API (HEAD git-${head})`,
    };
  }
  return {
    ok: false,
    detail:
      diff.status === 1
        ? `deployed ${build}, but API code changed by HEAD git-${head} (run npm run deploy)`
        : `deployed ${build} is not in local history (git fetch, or npm run deploy)`,
  };
}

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
  const deployed = deployedCodeCheck(h.build);
  if (deployed)
    check("deployed API code is current", deployed.ok, deployed.detail);
  else console.log(`- deployed build ${h.build} (no git checkout to compare)`);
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

  // Clock: every command names the version it was based on; the server
  // applies it once and bumps the version, and refuses a stale one.
  const clock = async (command: Record<string, unknown>) => {
    const response = await fetch(`${apiUrl}${path}/clock`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [RUN_TOKEN_HEADER]: token,
      },
      body: JSON.stringify(command),
      signal: AbortSignal.timeout(10_000),
    });
    return {
      status: response.status,
      body: await response.json().catch(() => null),
    };
  };
  const v1 = run.stateVersion;
  const played = await clock({ action: "play", expectedVersion: v1 });
  const playedView = RunViewSchema.safeParse(played.body);
  check(
    "play starts the clock and bumps the version",
    played.status === 200 &&
      playedView.success &&
      playedView.data.clock.running &&
      playedView.data.stateVersion === v1 + 1,
    `HTTP ${played.status}`,
  );
  const paused = await clock({ action: "pause", expectedVersion: v1 + 1 });
  const pausedView = RunViewSchema.safeParse(paused.body);
  check(
    "pause stops the clock and records both events",
    paused.status === 200 &&
      pausedView.success &&
      !pausedView.data.clock.running &&
      pausedView.data.stateVersion === v1 + 2 &&
      pausedView.data.events.some((e) => e.kind === "play") &&
      pausedView.data.events.some((e) => e.kind === "pause"),
    `HTTP ${paused.status}`,
  );
  const stale = await clock({ action: "play", expectedVersion: v1 });
  const staleError = ApiErrorSchema.safeParse(stale.body);
  check(
    "a command from a stale version is refused (409)",
    stale.status === 409 &&
      staleError.success &&
      staleError.data.error.code === "conflict",
    `HTTP ${stale.status}`,
  );

  // Fog: added once under a client-chosen ID; a retry with the same ID changes nothing.
  const fog = {
    eventId: randomUUID(),
    kind: "fog",
    zoneId: "FOG-YEW",
    startMinute: 0,
    endMinute: 240,
    effect: { type: "slowdown", speedPercent: 40 },
    expectedVersion: v1 + 2,
  };
  const postFog = async (body: Record<string, unknown>) => {
    const response = await fetch(`${apiUrl}${path}/events`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [RUN_TOKEN_HEADER]: token,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    return {
      status: response.status,
      body: await response.json().catch(() => null),
    };
  };
  const fogged = await postFog(fog);
  const fogView = RunViewSchema.safeParse(fogged.body);
  const added = fogView.success ? fogView.data.snapshot.disruptions : [];
  check(
    "fog is added and resolved to its roads",
    fogged.status === 200 &&
      added.length === 1 &&
      added[0]!.edgeIds.length > 0 &&
      fogView.success &&
      fogView.data.stateVersion === v1 + 3,
    `HTTP ${fogged.status}, roads ${added[0]?.edgeIds.join(" ") ?? "none"}`,
  );
  const retried = await postFog(fog);
  const retryView = RunViewSchema.safeParse(retried.body);
  check(
    "retrying the same fog event changes nothing",
    retried.status === 200 &&
      retryView.success &&
      retryView.data.stateVersion === v1 + 3 &&
      retryView.data.snapshot.disruptions.length === 1,
    `HTTP ${retried.status}`,
  );

  // Plans: ranked on the server from a frozen copy of the run and stored
  // under a plan ID; the run itself must not change.
  const postPlans = async (body: Record<string, unknown>) => {
    const response = await fetch(`${apiUrl}${path}/plans`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [RUN_TOKEN_HEADER]: token,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    return {
      status: response.status,
      requestId: response.headers.get("x-request-id"),
      body: await response.json().catch(() => null),
    };
  };
  const planned = await postPlans({ expectedVersion: v1 + 3 });
  const proposal = PlanProposalSchema.safeParse(planned.body);
  check(
    "POST /runs/{id}/plans ranks plans and stores them (201)",
    planned.status === 201 &&
      proposal.success &&
      proposal.data.stateVersion === v1 + 3 &&
      proposal.data.requestId === planned.requestId,
    proposal.success
      ? `plan ${proposal.data.planId}, ${proposal.data.evaluated} evaluated, orders at risk ${proposal.data.orders.map((o) => `${o.comparison.orderId}→${o.comparison.recommendedId ?? "none"}`).join(" ") || "none"}`
      : `HTTP ${planned.status}`,
  );
  const afterPlans = RunViewSchema.safeParse(
    (await get(path, undefined, { [RUN_TOKEN_HEADER]: token })).body,
  );
  check(
    "working plans out leaves the run unchanged",
    afterPlans.success && afterPlans.data.stateVersion === v1 + 3,
    afterPlans.success ? `version ${afterPlans.data.stateVersion}` : "",
  );
  const stalePlans = await postPlans({ expectedVersion: v1 });
  check(
    "plans for a stale version are refused (409)",
    stalePlans.status === 409,
    `HTTP ${stalePlans.status}`,
  );

  // Approval on the deployed table: close Agra–Etawah so the hospital's
  // order is at risk, then check a stale approval, a race and a retry.
  const closed = await postFog({
    eventId: randomUUID(),
    kind: "fog",
    zoneId: "FOG-AGE",
    startMinute: 0,
    endMinute: 400,
    effect: { type: "closure" },
    expectedVersion: v1 + 3,
  });
  check("a closure is added", closed.status === 200, `HTTP ${closed.status}`);
  const v2 = v1 + 4;
  const approve = async (planId: string, body: Record<string, unknown>) => {
    const response = await fetch(`${apiUrl}${path}/plans/${planId}/approve`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [RUN_TOKEN_HEADER]: token,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    return {
      status: response.status,
      requestId: response.headers.get("x-request-id"),
      body: await response.json().catch(() => null),
    };
  };
  const atRisk = PlanProposalSchema.safeParse(
    (await postPlans({ expectedVersion: v2 })).body,
  );
  const SUBSTITUTE = "substitute:SHP-1:WH-B:WH-D";
  const sub = atRisk.success
    ? atRisk.data.orders
        .flatMap((o) => o.comparison.options)
        .find((o) => o.id === SUBSTITUTE && o.feasible)
    : undefined;
  check(
    "with Agra–Etawah closed, Kanpur can supply the hospital",
    sub !== undefined,
    atRisk.success ? `plan ${atRisk.data.planId}` : "no proposal",
  );
  if (atRisk.success && sub) {
    // A competing order takes Kanpur's stock; the stale approval is refused.
    const taken = await postFog({
      eventId: randomUUID(),
      kind: "competing-order",
      warehouseId: "WH-D",
      skuId: "SKU-BLANKET",
      units: 100,
      expectedVersion: v2,
    });
    check(
      "a competing order sets 100 units aside at Kanpur",
      taken.status === 200,
      `HTTP ${taken.status}`,
    );
    const v3 = v2 + 1;
    const stale = await approve(atRisk.data.planId, {
      idempotencyKey: randomUUID(),
      optionId: SUBSTITUTE,
      expectedVersion: v3,
    });
    const refusal = ApprovalRefusalSchema.safeParse(stale.body);
    const fresh = refusal.success ? refusal.data.fresh : null;
    const best = fresh?.orders[0]?.comparison.recommendedId ?? null;
    check(
      "the stale approval is refused (409) with fresh plans",
      stale.status === 409 &&
        refusal.success &&
        refusal.data.error.code === "plan-rejected" &&
        fresh !== null &&
        best !== null &&
        best !== SUBSTITUTE,
      refusal.success
        ? `${refusal.data.reasons.map((r) => r.message).join(" ")} Fresh best: ${best ?? "none"}`
        : `HTTP ${stale.status}`,
    );
    const afterStale = RunViewSchema.safeParse(
      (await get(path, undefined, { [RUN_TOKEN_HEADER]: token })).body,
    );
    check(
      "the refused approval wrote nothing",
      afterStale.success &&
        afterStale.data.stateVersion === v3 &&
        afterStale.data.receipts.length === 0,
      afterStale.success ? `version ${afterStale.data.stateVersion}` : "",
    );

    if (fresh && best) {
      // Two approvals at once: exactly one is saved.
      const bodies = [randomUUID(), randomUUID()].map((idempotencyKey) => ({
        idempotencyKey,
        optionId: best,
        expectedVersion: v3,
      }));
      const race = await Promise.all(
        bodies.map((b) => approve(fresh.planId, b)),
      );
      const statuses = race.map((r) => r.status).sort();
      check(
        "two simultaneous approvals: exactly one succeeds, the other gets 409",
        statuses[0] === 200 && statuses[1] === 409,
        `HTTP ${statuses.join(", ")}`,
      );
      const winner = race.findIndex((r) => r.status === 200);
      const won = ApprovalResultSchema.safeParse(race[winner]?.body);
      const lostBody = ApprovalRefusalSchema.safeParse(race[1 - winner]?.body);
      check(
        "the loser gets fresh plans and the run as saved",
        lostBody.success && lostBody.data.run?.stateVersion === v3 + 1,
        lostBody.success ? lostBody.data.error.message : "",
      );
      if (won.success && winner >= 0) {
        const retry = await approve(fresh.planId, bodies[winner]!);
        const again = ApprovalResultSchema.safeParse(retry.body);
        check(
          "retrying the successful approval returns the original receipt",
          retry.status === 200 &&
            again.success &&
            again.data.replayed &&
            JSON.stringify(again.data.receipt) ===
              JSON.stringify(won.data.receipt),
          `receipt ${won.data.receipt.receiptId}, request ${won.data.receipt.requestId}`,
        );
        const saved = RunViewSchema.safeParse(
          (await get(path, undefined, { [RUN_TOKEN_HEADER]: token })).body,
        );
        check(
          "exactly one receipt and one approval are stored",
          saved.success &&
            saved.data.stateVersion === v3 + 1 &&
            saved.data.receipts.length === 1 &&
            saved.data.events.filter((e) => e.kind === "approved").length ===
              1 &&
            saved.data.inventory[0]?.total === 810,
          saved.success
            ? `version ${saved.data.stateVersion}, receipts ${saved.data.receipts.length}, units ${saved.data.inventory[0]?.total}`
            : "",
        );
      }
    }
  }
}

const badFixture = await fetch(apiUrl + "/runs", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ fixture: "../etc/passwd" }),
  signal: AbortSignal.timeout(10_000),
});
check("unknown fixture is rejected (400)", badFixture.status === 400);

// Browsers send a preflight before POST /runs (JSON body) and GET /runs/{id},
// clock, events and plans (token header). It must be a 2xx with the CORS headers, or the browser blocks the call.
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
  [`${sampleRun}/clock`, "POST", RUN_TOKEN_HEADER],
  [`${sampleRun}/events`, "POST", RUN_TOKEN_HEADER],
  [`${sampleRun}/plans`, "POST", RUN_TOKEN_HEADER],
  [
    `${sampleRun}/plans/00000000-0000-4000-8000-000000000000/approve`,
    "POST",
    RUN_TOKEN_HEADER,
  ],
] as const) {
  const p = await preflight(path, method, header, browserOrigin);
  check(
    `preflight ${method} ${path.replace(sampleRun, "/runs/{id}").replace(/plans\/[0-9a-f-]{36}/, "plans/{planId}")} from ${browserOrigin}`,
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
