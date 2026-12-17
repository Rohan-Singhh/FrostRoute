import {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import {
  ClockCommandSchema,
  CreateRunRequestSchema,
  CreatedRunSchema,
  DEFAULT_SIM_SPEED,
  HORIZON_MINUTE,
  RUN_TOKEN_HEADER,
  RunViewSchema,
  type ClockCommand,
  type RunEvent,
  type RunView,
} from "../../../../packages/contracts/src/index";
import {
  advanceTo,
  roundMinute,
  simMinuteAt,
  summarizeInventory,
} from "../../../../packages/engine/src/index";
import type { ApiRequest, RouteResult, Logger } from "../app";
import { FIXTURE_IDS, loadFixture } from "../fixtures";
import { ConflictError, RunLimitError, type RunRepo } from "../storage/runRepo";
import type { StoredRun } from "../storage/runItems";

export const RUN_TTL_SECONDS = 24 * 60 * 60;
export const DEFAULT_RUNS_PER_DAY = 200;
const MAX_BODY_BYTES = 10_000;
/** Commands and movements one run may record. Keeps a public demo's storage bounded. */
export const MAX_RUN_EVENTS = 400;
/** The view carries the most recent events only. */
const VIEW_EVENTS = 100;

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
    | "bad-request"
    | "unauthorized"
    | "forbidden"
    | "not-found"
    | "conflict"
    | "run-limit",
  message: string,
) => RouteResult;

export const hashToken = (token: string) =>
  createHash("sha256").update(token, "utf8").digest("hex");

function tokenMatches(token: string, expectedHash: string): boolean {
  const actual = Buffer.from(hashToken(token), "hex");
  const expected = Buffer.from(expectedHash, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function toRunView(run: StoredRun, now: Date): RunView {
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
    settledMinute: meta.settledMinute,
    clock: meta.clock,
    horizonMinute: HORIZON_MINUTE,
    serverTime: now.toISOString(),
    snapshot,
    inventory: summarizeInventory(snapshot),
    events: run.events.slice(-VIEW_EVENTS),
  });
}

function parseJson(req: ApiRequest, error: ErrorFn): unknown {
  const raw = req.body ?? "";
  if (Buffer.byteLength(raw) > MAX_BODY_BYTES) {
    return error(400, "bad-request", "Request body too large");
  }
  try {
    return { json: JSON.parse(raw || "{}") as unknown };
  } catch {
    return error(400, "bad-request", "Body must be JSON");
  }
}

/** POST /runs — creates an isolated run from an allowlisted fixture. */
export async function createRun(
  deps: RunDeps,
  req: ApiRequest,
  error: ErrorFn,
): Promise<RouteResult> {
  const parsed = parseJson(req, error);
  if (!isJson(parsed)) return parsed as RouteResult;
  const body = CreateRunRequestSchema.safeParse(parsed.json);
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
      clock: {
        anchorMinute: 0,
        anchorAt: now.toISOString(),
        speed: DEFAULT_SIM_SPEED,
        running: false,
      },
      settledMinute: 0,
      eventSeq: 0,
    },
    snapshot: fixture.snapshot,
    events: [],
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
    body: CreatedRunSchema.parse({ token, run: toRunView(run, now) }),
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const isJson = (value: unknown): value is { json: unknown } =>
  typeof value === "object" && value !== null && "json" in value;

/** Loads a run and checks its token. Returns the run, or the error to send. */
async function openRun(
  deps: RunDeps,
  req: ApiRequest,
  runId: string,
  error: ErrorFn,
): Promise<{ run: StoredRun } | { failed: RouteResult }> {
  const fail = (result: RouteResult) => ({ failed: result });
  if (!UUID.test(runId)) return fail(error(404, "not-found", "No such run"));
  const token = req.headers[RUN_TOKEN_HEADER];
  if (!token) {
    return fail(
      error(401, "unauthorized", `Send the run token in ${RUN_TOKEN_HEADER}`),
    );
  }
  const run = await deps.repo.getRun(runId);
  // TTL deletion can lag by up to two days, so expiry is enforced here too.
  if (!run || run.meta.expiresAt * 1000 <= deps.now().getTime()) {
    return fail(error(404, "not-found", "No such run, or it has expired"));
  }
  if (!tokenMatches(token, run.meta.tokenHash)) {
    deps.logger.info({
      msg: "run token rejected",
      requestId: req.requestId,
      runId,
    });
    return fail(error(403, "forbidden", "This token does not open this run"));
  }
  return { run };
}

/** GET /runs/{id} — requires the run's token. Read-only: clients advance the clock themselves. */
export async function getRun(
  deps: RunDeps,
  req: ApiRequest,
  runId: string,
  error: ErrorFn,
): Promise<RouteResult> {
  const opened = await openRun(deps, req, runId, error);
  if ("failed" in opened) return opened.failed;
  return { statusCode: 200, body: toRunView(opened.run, deps.now()) };
}

/**
 * POST /runs/{id}/clock — play, pause, change speed or reset. The stored state
 * is first settled to the current simulation minute, then the command applies,
 * and both are written in one transaction guarded by the state version.
 */
export async function clockCommand(
  deps: RunDeps,
  req: ApiRequest,
  runId: string,
  error: ErrorFn,
): Promise<RouteResult> {
  const parsed = parseJson(req, error);
  if (!isJson(parsed)) return parsed as RouteResult;
  const command = ClockCommandSchema.safeParse(parsed.json);
  if (!command.success) {
    return error(
      400,
      "bad-request",
      'Send {"action": "play" | "pause" | "reset", "expectedVersion": n} or {"action": "speed", "speed": n, "expectedVersion": n}',
    );
  }
  const opened = await openRun(deps, req, runId, error);
  if ("failed" in opened) return opened.failed;
  const previous = opened.run;
  const now = deps.now();
  if (command.data.expectedVersion !== previous.meta.stateVersion) {
    return error(
      409,
      "conflict",
      `The run is at version ${previous.meta.stateVersion}; reload it and try again`,
    );
  }
  if (previous.meta.eventSeq >= MAX_RUN_EVENTS) {
    return error(
      429,
      "run-limit",
      "This run has reached its command limit. Start a new run.",
    );
  }

  const next = applyCommand(previous, command.data, now);
  if (!next) {
    const fixtureGone = command.data.action === "reset";
    return fixtureGone
      ? error(
          409,
          "conflict",
          "This run's fixture no longer exists; start a new run",
        )
      : { statusCode: 200, body: toRunView(previous, now) };
  }
  try {
    await deps.repo.saveRun(previous, next);
  } catch (err) {
    if (err instanceof ConflictError) {
      return error(
        409,
        "conflict",
        "The run changed meanwhile; reload it and try again",
      );
    }
    throw err;
  }
  deps.logger.info({
    msg: "clock command",
    requestId: req.requestId,
    runId,
    action: command.data.action,
    minute: next.meta.settledMinute,
    stateVersion: next.meta.stateVersion,
    events: next.meta.eventSeq - previous.meta.eventSeq,
  });
  return { statusCode: 200, body: toRunView(next, now) };
}

/**
 * The run after a command, or null when nothing would change (for example
 * play while already playing). Pure apart from reading the fixture for reset.
 */
export function applyCommand(
  previous: StoredRun,
  command: ClockCommand,
  now: Date,
): StoredRun | null {
  const { meta } = previous;
  const minute = roundMinute(simMinuteAt(meta.clock, now.getTime()));
  const at = now.toISOString();
  let seq = meta.eventSeq;
  const record = (e: Omit<RunEvent, "seq" | "at">): RunEvent => ({
    seq: ++seq,
    at,
    ...e,
  });

  if (command.action === "reset") {
    const fixture = loadFixture(meta.fixtureId);
    if (!fixture) return null;
    // Back to the fixture's starting state. History is kept; the reset is recorded in it.
    const reset = record({ kind: "reset", minute: 0 });
    return {
      meta: {
        ...meta,
        stateVersion: meta.stateVersion + 1,
        clock: { ...meta.clock, anchorMinute: 0, anchorAt: at, running: false },
        settledMinute: 0,
        eventSeq: seq,
      },
      snapshot: fixture.snapshot,
      events: [...previous.events, reset],
    };
  }

  const clock = { ...meta.clock };
  if (command.action === "play") {
    if (clock.running || minute >= HORIZON_MINUTE) return null;
    clock.running = true;
  } else if (command.action === "pause") {
    if (!clock.running) return null;
    clock.running = false;
  } else if ("speed" in command) {
    if (clock.speed === command.speed) return null;
    clock.speed = command.speed;
  }
  clock.anchorMinute = minute;
  clock.anchorAt = at;

  // Settle movement up to now, so stored state matches what every client saw.
  const advanced = advanceTo(previous.snapshot, minute);
  const events = advanced.events.map((e) =>
    record({
      kind: e.kind,
      minute: e.minute,
      shipmentId: e.shipmentId,
      vehicleId: e.vehicleId,
      locationId: e.locationId,
    }),
  );
  events.push(
    record({
      kind: command.action,
      minute,
      ...("speed" in command ? { speed: command.speed } : {}),
    }),
  );
  return {
    meta: {
      ...meta,
      stateVersion: meta.stateVersion + 1,
      clock,
      settledMinute: minute,
      eventSeq: seq,
    },
    snapshot: advanced.snapshot,
    events: [...previous.events, ...events],
  };
}
