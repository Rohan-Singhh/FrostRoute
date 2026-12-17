import {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import {
  CreateRunRequestSchema,
  CreatedRunSchema,
  RUN_TOKEN_HEADER,
  RunViewSchema,
  type RunView,
} from "../../../../packages/contracts/src/index";
import { summarizeInventory } from "../../../../packages/engine/src/index";
import type { ApiRequest, RouteResult, Logger } from "../app";
import { FIXTURE_IDS, loadFixture } from "../fixtures";
import { RunLimitError, type RunRepo } from "../storage/runRepo";
import type { StoredRun } from "../storage/runItems";

export const RUN_TTL_SECONDS = 24 * 60 * 60;
export const DEFAULT_RUNS_PER_DAY = 200;
const MAX_BODY_BYTES = 10_000;

export interface RunDeps {
  repo: RunRepo;
  logger: Logger;
  now: () => Date;
  runsPerDay: number;
  newRunId?: () => string;
  newToken?: () => string;
}

type ErrorFn = (
  status: number,
  code:
    "bad-request" | "unauthorized" | "forbidden" | "not-found" | "run-limit",
  message: string,
) => RouteResult;

export const hashToken = (token: string) =>
  createHash("sha256").update(token, "utf8").digest("hex");

function tokenMatches(token: string, expectedHash: string): boolean {
  const actual = Buffer.from(hashToken(token), "hex");
  const expected = Buffer.from(expectedHash, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function toRunView(run: StoredRun): RunView {
  const { meta, snapshot } = run;
  return RunViewSchema.parse({
    runId: meta.runId,
    fixtureId: meta.fixtureId,
    title: meta.title,
    provenance: meta.provenance,
    clockStartLabel: meta.clockStartLabel,
    createdAt: meta.createdAt,
    expiresAt: new Date(meta.expiresAt * 1000).toISOString(),
    stateVersion: meta.stateVersion,
    snapshot,
    inventory: summarizeInventory(snapshot),
  });
}

/** POST /runs — creates an isolated run from an allowlisted fixture. */
export async function createRun(
  deps: RunDeps,
  req: ApiRequest,
  error: ErrorFn,
): Promise<RouteResult> {
  const raw = req.body ?? "";
  if (Buffer.byteLength(raw) > MAX_BODY_BYTES) {
    return error(400, "bad-request", "Request body too large");
  }
  let json: unknown;
  try {
    json = JSON.parse(raw || "{}");
  } catch {
    return error(400, "bad-request", "Body must be JSON");
  }
  const body = CreateRunRequestSchema.safeParse(json);
  if (!body.success) {
    return error(400, "bad-request", `Send {"fixture": "${FIXTURE_IDS[0]}"}`);
  }
  const fixture = loadFixture(body.data.fixture);
  if (!fixture) {
    return error(
      400,
      "bad-request",
      `Unknown fixture. Use one of: ${FIXTURE_IDS.join(", ")}`,
    );
  }

  const now = deps.now();
  const nowSeconds = Math.floor(now.getTime() / 1000);
  const token = (
    deps.newToken ?? (() => randomBytes(32).toString("base64url"))
  )();
  const run: StoredRun = {
    meta: {
      runId: (deps.newRunId ?? randomUUID)(),
      fixtureId: fixture.id,
      title: fixture.title,
      provenance: fixture.provenance,
      clockStartLabel: fixture.clockStartLabel,
      createdAt: now.toISOString(),
      expiresAt: nowSeconds + RUN_TTL_SECONDS,
      tokenHash: hashToken(token),
      stateVersion: 1,
    },
    snapshot: fixture.snapshot,
  };

  try {
    await deps.repo.createRun(run, {
      day: now.toISOString().slice(0, 10),
      max: deps.runsPerDay,
      counterExpiresAt: nowSeconds + 2 * RUN_TTL_SECONDS,
    });
  } catch (err) {
    if (err instanceof RunLimitError) {
      return error(
        429,
        "run-limit",
        "Today's demo run limit is reached. Try again tomorrow (UTC).",
      );
    }
    throw err;
  }

  deps.logger.info({
    msg: "run created",
    requestId: req.requestId,
    runId: run.meta.runId,
    fixture: fixture.id,
  });
  return {
    statusCode: 201,
    body: CreatedRunSchema.parse({ token, run: toRunView(run) }),
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** GET /runs/{id} — requires the run's token. */
export async function getRun(
  deps: RunDeps,
  req: ApiRequest,
  runId: string,
  error: ErrorFn,
): Promise<RouteResult> {
  if (!UUID.test(runId)) return error(404, "not-found", "No such run");
  const token = req.headers[RUN_TOKEN_HEADER];
  if (!token) {
    return error(
      401,
      "unauthorized",
      `Send the run token in ${RUN_TOKEN_HEADER}`,
    );
  }
  const run = await deps.repo.getRun(runId);
  // TTL deletion can lag by up to two days, so expiry is enforced here too.
  if (!run || run.meta.expiresAt * 1000 <= deps.now().getTime()) {
    return error(404, "not-found", "No such run, or it has expired");
  }
  if (!tokenMatches(token, run.meta.tokenHash)) {
    deps.logger.info({
      msg: "run token rejected",
      requestId: req.requestId,
      runId,
    });
    return error(403, "forbidden", "This token does not open this run");
  }
  return { statusCode: 200, body: toRunView(run) };
}
