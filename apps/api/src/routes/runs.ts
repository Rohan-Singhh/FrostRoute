import {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import {
  ClockCommandSchema,
  CompetingOrderRequestSchema,
  CreateRunRequestSchema,
  CreatedRunSchema,
  DEFAULT_SIM_SPEED,
  BreakdownOpsSchema,
  BreakdownRequestSchema,
  FogEventRequestSchema,
  HORIZON_MINUTE,
  SpeedLimitRequestSchema,
  MAX_DISRUPTIONS,
  RUN_TOKEN_HEADER,
  RunViewSchema,
  WinterRulesSchema,
  type ClockCommand,
  type CompetingOrderRequest,
  type Disruption,
  type BreakdownRequest,
  type FogEventRequest,
  type SpeedLimitRequest,
  type RunEvent,
  type RunView,
} from "../../../../packages/contracts/src/index";
import {
  advanceTo,
  edgesInZone,
  clockMoving,
  roundMinute,
  routeTimeline,
  simMinuteAt,
  summarizeInventory,
} from "../../../../packages/engine/src/index";
import type { ApiRequest, RouteResult, Logger } from "../app";
import { FIXTURE_IDS, loadFixture } from "../fixtures";
import { ConflictError, RunLimitError, type RunRepo } from "../storage/runRepo";
import type { StoredRun } from "../storage/runItems";
import breakdownOps from "../../../../data/scenarios/breakdown.json";
import winterRules from "../../../../data/scenarios/winter-rules.json";

const BREAKDOWNS = BreakdownOpsSchema.parse(breakdownOps);
const WINTER_RULES = WinterRulesSchema.parse(winterRules);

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

export type ErrorFn = (
  status: number,
  code:
    | "bad-request"
    | "unauthorized"
    | "forbidden"
    | "not-found"
    | "conflict"
    | "run-limit"
    | "plan-expired"
    | "plan-rejected"
    | "needs-approval"
    | "key-reused",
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
    receipts: run.receipts ?? [],
  });
}

export function parseJson(req: ApiRequest, error: ErrorFn): unknown {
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

export const isJson = (value: unknown): value is { json: unknown } =>
  typeof value === "object" && value !== null && "json" in value;

/** Loads a run and checks its token. Returns the run, or the error to send. */
export async function openRun(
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
      'Send {"action": "play", "untilMinute"?: m, "expectedVersion": n}, {"action": "pause" | "reset", "expectedVersion": n} or {"action": "speed", "speed": n, "expectedVersion": n}',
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
  const running = roundMinute(simMinuteAt(meta.clock, now.getTime()));
  // A paused clock rests on a whole minute, so "now" means the minute shown.
  const minute =
    command.action === "pause"
      ? Math.min(HORIZON_MINUTE, Math.ceil(running))
      : running;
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
        clock: {
          anchorMinute: 0,
          anchorAt: at,
          speed: meta.clock.speed,
          running: false,
        },
        settledMinute: 0,
        eventSeq: seq,
      },
      snapshot: fixture.snapshot,
      events: [...previous.events, reset],
      ...keptReceipts(previous),
    };
  }

  const clock = { ...meta.clock };
  if (command.action === "play") {
    if (minute >= HORIZON_MINUTE) return null;
    // A stop already reached (or passed) asks for nothing.
    if (command.untilMinute !== undefined && command.untilMinute <= minute) {
      return null;
    }
    const until = command.untilMinute;
    // Already moving towards the same stop: nothing to change.
    if (clockMoving(clock, now.getTime()) && clock.untilMinute === until) {
      return null;
    }
    clock.running = true;
    if (until === undefined) delete clock.untilMinute;
    else clock.untilMinute = until;
  } else if (command.action === "pause") {
    if (!clock.running) return null;
    clock.running = false;
    delete clock.untilMinute;
  } else if ("speed" in command) {
    if (clock.speed === command.speed) return null;
    clock.speed = command.speed;
  }
  clock.anchorMinute = minute;
  clock.anchorAt = at;

  const { snapshot, events } = settle(previous, minute, record);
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
    snapshot,
    events: [...previous.events, ...events],
    ...keptReceipts(previous),
  };
}

/** Receipts are history: every state change keeps them, as storage does. */
const keptReceipts = (run: StoredRun) =>
  run.receipts ? { receipts: run.receipts } : {};

export type Recorder = (e: Omit<RunEvent, "seq" | "at">) => RunEvent;

/** Settles movement up to a minute, so stored state matches what every client saw. */
export function settle(previous: StoredRun, minute: number, record: Recorder) {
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
  return { snapshot: advanced.snapshot, events };
}

/** Identifies a request by its content, so a retry is told apart from a reused ID. */
function digestOf(parts: unknown[]): string {
  return createHash("sha256")
    .update(JSON.stringify(parts), "utf8")
    .digest("hex");
}

export function fogDigest(r: FogEventRequest): string {
  return digestOf([
    r.eventId,
    r.kind,
    r.zoneId,
    r.startMinute,
    r.endMinute,
    r.effect.type,
    r.effect.type === "slowdown" ? r.effect.speedPercent : null,
  ]);
}

const EVENT_HELP =
  'Send {"eventId": uuid, "kind": "fog" | "accident", "zoneId", "startMinute", "endMinute", "effect": {"type": "slowdown", "speedPercent": 10-90} | {"type": "closure"}, "expectedVersion"}; {"eventId", "kind": "speed-limit", "ruleId", "expectedVersion"}; or {"eventId", "kind": "breakdown", "vehicleId", "nodeId", "cause": "tyre-burst" | "battery" | "engine", "expectedVersion"}';

/** Works out the disruption for a request at a minute, or the problem with it. */
type Builder = (
  snapshot: StoredRun["snapshot"],
  minute: number,
) =>
  | Omit<Disruption, "id" | "requestDigest" | "injectedMinute">
  | {
      problem: string;
    };

/**
 * POST /runs/{id}/events — adds a simulated event: fog, a pile-up, a
 * seasonal speed limit, a truck breakdown or (handled separately) a
 * competing order. Settles movement to now, works out what the event does
 * and stores it, all in one version-checked transaction. Retrying the same
 * event ID with the same content returns the run unchanged, whatever its
 * version.
 */
export async function fogEvent(
  deps: RunDeps,
  req: ApiRequest,
  runId: string,
  error: ErrorFn,
): Promise<RouteResult> {
  const parsed = parseJson(req, error);
  if (!isJson(parsed)) return parsed as RouteResult;
  const kind = (parsed.json as { kind?: unknown } | null)?.kind;
  if (kind === "competing-order") {
    return competingOrder(deps, req, runId, parsed.json, error);
  }
  if (kind === "speed-limit") {
    const r = SpeedLimitRequestSchema.safeParse(parsed.json);
    if (!r.success) return error(400, "bad-request", EVENT_HELP);
    return addEvent(deps, req, runId, error, {
      eventId: r.data.eventId,
      expectedVersion: r.data.expectedVersion,
      digest: digestOf([r.data.eventId, r.data.kind, r.data.ruleId]),
      build: (snapshot, minute) => speedLimitFor(snapshot, r.data, minute),
    });
  }
  if (kind === "breakdown") {
    const r = BreakdownRequestSchema.safeParse(parsed.json);
    if (!r.success) return error(400, "bad-request", EVENT_HELP);
    return addEvent(deps, req, runId, error, {
      eventId: r.data.eventId,
      expectedVersion: r.data.expectedVersion,
      digest: digestOf([
        r.data.eventId,
        r.data.kind,
        r.data.vehicleId,
        r.data.nodeId,
        r.data.cause,
      ]),
      build: (snapshot, minute) => breakdownFor(snapshot, r.data, minute),
    });
  }
  const request = FogEventRequestSchema.safeParse(parsed.json);
  if (!request.success) return error(400, "bad-request", EVENT_HELP);
  return addEvent(deps, req, runId, error, {
    eventId: request.data.eventId,
    expectedVersion: request.data.expectedVersion,
    digest: fogDigest(request.data),
    build: (snapshot, minute) => fogFor(snapshot, request.data, minute),
  });
}

async function addEvent(
  deps: RunDeps,
  req: ApiRequest,
  runId: string,
  error: ErrorFn,
  e: {
    eventId: string;
    expectedVersion: number;
    digest: string;
    build: Builder;
  },
): Promise<RouteResult> {
  const opened = await openRun(deps, req, runId, error);
  if ("failed" in opened) return opened.failed;
  const previous = opened.run;
  const now = deps.now();

  const existing = previous.snapshot.disruptions.find(
    (d) => d.id === e.eventId,
  );
  if (existing) {
    return existing.requestDigest === e.digest
      ? { statusCode: 200, body: toRunView(previous, now) }
      : error(
          409,
          "conflict",
          "This event ID was already used for a different event",
        );
  }
  if (e.expectedVersion !== previous.meta.stateVersion) {
    return error(
      409,
      "conflict",
      `The run is at version ${previous.meta.stateVersion}; reload it and try again`,
    );
  }
  if (
    previous.meta.eventSeq >= MAX_RUN_EVENTS ||
    previous.snapshot.disruptions.length >= MAX_DISRUPTIONS
  ) {
    return error(
      429,
      "run-limit",
      "This run has reached its event limit. Reset it or start a new run.",
    );
  }

  const next = applyDisruption(previous, e.eventId, e.digest, e.build, now);
  if ("problem" in next) return error(400, "bad-request", next.problem);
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
  const added = next.snapshot.disruptions.at(-1)!;
  deps.logger.info({
    msg: "event",
    requestId: req.requestId,
    runId,
    disruptionId: added.id,
    kind: added.kind,
    zoneId: added.zoneId,
    ruleId: added.ruleId,
    vehicleId: added.vehicleId,
    nodeId: added.nodeId,
    effect: added.effect.type,
    startMinute: added.startMinute,
    endMinute: added.endMinute,
    roads: added.edgeIds.length,
    stateVersion: next.meta.stateVersion,
  });
  return { statusCode: 200, body: toRunView(next, now) };
}

/**
 * The run with an event added, or the problem with the request. Nothing
 * starts before the current minute: what already happened stays as it was.
 */
export function applyDisruption(
  previous: StoredRun,
  eventId: string,
  digest: string,
  build: Builder,
  now: Date,
): StoredRun | { problem: string } {
  const { meta } = previous;
  const minute = roundMinute(simMinuteAt(meta.clock, now.getTime()));
  if (minute >= HORIZON_MINUTE) {
    return { problem: "The simulated day is over. Reset the run first." };
  }
  const at = now.toISOString();
  let seq = meta.eventSeq;
  const record: Recorder = (e) => ({ seq: ++seq, at, ...e });
  const { snapshot, events } = settle(previous, minute, record);
  const built = build(snapshot, minute);
  if ("problem" in built) return built;
  const disruption = {
    ...built,
    id: eventId,
    injectedMinute: minute,
    requestDigest: digest,
  } as Disruption;
  events.push(
    record({
      kind: disruption.kind,
      minute,
      disruptionId: disruption.id,
      ...(disruption.vehicleId ? { vehicleId: disruption.vehicleId } : {}),
      ...(disruption.nodeId &&
      snapshot.locations.some((l) => l.id === disruption.nodeId)
        ? { locationId: disruption.nodeId }
        : {}),
    }),
  );
  return {
    meta: {
      ...meta,
      stateVersion: meta.stateVersion + 1,
      settledMinute: minute,
      eventSeq: seq,
    },
    snapshot: {
      ...snapshot,
      disruptions: [...snapshot.disruptions, disruption],
    },
    events: [...previous.events, ...events],
    ...keptReceipts(previous),
  };
}

/** Fog or a pile-up over a belt of road, from the request's times. */
function fogFor(
  snapshot: StoredRun["snapshot"],
  request: FogEventRequest,
  minute: number,
): ReturnType<Builder> {
  const zone = snapshot.fogZones.find((z) => z.id === request.zoneId);
  if (!zone) {
    const known = snapshot.fogZones.map((z) => z.id).join(", ");
    return { problem: `Unknown fog zone. Use one of: ${known}` };
  }
  // The client's clock may lag the server's by a request's round trip.
  const startMinute = Math.max(request.startMinute, Math.ceil(minute));
  if (request.endMinute <= startMinute) {
    return {
      problem: `This event would be over before it starts: it is already minute ${Math.ceil(minute)}`,
    };
  }
  const edgeIds = edgesInZone(snapshot, zone);
  if (!edgeIds.length) {
    return { problem: `Fog zone ${zone.id} covers no roads` };
  }
  if (request.kind === "accident" && request.effect.type !== "closure") {
    return { problem: "A pile-up closes the road: send a closure." };
  }
  return {
    kind: request.kind,
    zoneId: zone.id,
    edgeIds,
    startMinute,
    endMinute: request.endMinute,
    effect: request.effect,
  };
}

/** A seasonal speed limit, from now to the end of the day. */
function speedLimitFor(
  snapshot: StoredRun["snapshot"],
  request: SpeedLimitRequest,
  minute: number,
): ReturnType<Builder> {
  const rule = WINTER_RULES.rules.find((r) => r.id === request.ruleId);
  if (!rule) {
    return {
      problem: `Unknown rule. Use one of: ${WINTER_RULES.rules.map((r) => r.id).join(", ")}`,
    };
  }
  const assumed = snapshot.roads.speedsKmh?.expressway ?? 55;
  const percent = Math.floor((rule.limitKmh / assumed) * 100);
  if (percent >= 100) {
    return {
      problem: `${rule.title} is above the ${assumed} km/h the network assumes for a loaded truck, so it changes nothing.`,
    };
  }
  if (snapshot.disruptions.some((d) => d.ruleId === rule.id)) {
    return { problem: `${rule.title} is already in force.` };
  }
  return {
    kind: "speed-limit",
    ruleId: rule.id,
    edgeIds: rule.edgeIds,
    startMinute: Math.ceil(minute),
    endMinute: HORIZON_MINUTE,
    effect: {
      type: "slowdown",
      speedPercent: Math.max(10, Math.min(90, percent)),
    },
  };
}

/**
 * A breakdown when the truck reaches a node still ahead on its current trip
 * (or where it is held now), lasting the cause's repair time.
 */
function breakdownFor(
  snapshot: StoredRun["snapshot"],
  request: BreakdownRequest,
  minute: number,
): ReturnType<Builder> {
  const v = snapshot.vehicles.find((x) => x.id === request.vehicleId);
  if (!v) return { problem: "Unknown truck." };
  if (
    snapshot.disruptions.some(
      (d) =>
        d.kind === "breakdown" && d.vehicleId === v.id && d.endMinute > minute,
    )
  ) {
    return { problem: `${v.name} has already broken down.` };
  }
  const trip = snapshot.shipments
    .filter((x) => x.vehicleId === v.id && x.status !== "delivered")
    .sort(
      (a, b) => a.departMinute - b.departMinute || a.id.localeCompare(b.id),
    )[0];
  if (!trip || trip.handoff || trip.collect) {
    return { problem: `${v.name} is not on a trip it could break down on.` };
  }
  const t = routeTimeline(snapshot, trip);
  const held = t.holds.find(
    (h) => h.startMinute <= minute && minute < h.endMinute,
  );
  const reach =
    held?.nodeId === request.nodeId
      ? minute
      : t.legs.find((l) => l.toNode === request.nodeId && l.endMinute >= minute)
          ?.endMinute;
  if (reach === undefined || request.nodeId === trip.destinationId) {
    return {
      problem: `${v.name} does not reach that place again before it delivers.`,
    };
  }
  const repair = BREAKDOWNS.causes[request.cause].repairMinutes;
  const startMinute = Math.max(Math.ceil(minute), Math.ceil(reach - 1e-6));
  if (startMinute >= HORIZON_MINUTE) {
    return { problem: `${v.name} gets there after the simulated day ends.` };
  }
  return {
    kind: "breakdown",
    vehicleId: v.id,
    nodeId: request.nodeId,
    cause: request.cause,
    edgeIds: [],
    startMinute,
    endMinute: Math.min(HORIZON_MINUTE, startMinute + repair),
    effect: { type: "closure" },
  };
}

/**
 * A competing order (simulated): another customer's order, outside this
 * network, sets units aside at a warehouse. Settles movement to now, moves
 * the units from available to reserved and records the event, in one
 * version-checked transaction. The units then stay reserved for that order;
 * nothing in the network delivers them. Retrying the same event ID with the
 * same content returns the run unchanged.
 */
async function competingOrder(
  deps: RunDeps,
  req: ApiRequest,
  runId: string,
  json: unknown,
  error: ErrorFn,
): Promise<RouteResult> {
  const request = CompetingOrderRequestSchema.safeParse(json);
  if (!request.success) {
    return error(
      400,
      "bad-request",
      'Send {"eventId": uuid, "kind": "competing-order", "warehouseId", "skuId", "units", "expectedVersion"}',
    );
  }
  const opened = await openRun(deps, req, runId, error);
  if ("failed" in opened) return opened.failed;
  const previous = opened.run;
  const now = deps.now();
  const r = request.data;
  const existing = previous.events.find((e) => e.eventId === r.eventId);
  if (existing) {
    const same =
      existing.kind === "competing-order" &&
      existing.locationId === r.warehouseId &&
      existing.skuId === r.skuId &&
      existing.units === r.units;
    return same
      ? { statusCode: 200, body: toRunView(previous, now) }
      : error(
          409,
          "conflict",
          "This event ID was already used for a different event",
        );
  }
  if (r.expectedVersion !== previous.meta.stateVersion) {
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
      "This run has reached its event limit. Reset it or start a new run.",
    );
  }
  const next = applyCompetingOrder(previous, r, req.requestId, now);
  if ("problem" in next) return error(400, "bad-request", next.problem);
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
    msg: "competing order",
    requestId: req.requestId,
    runId,
    warehouseId: r.warehouseId,
    skuId: r.skuId,
    units: r.units,
    stateVersion: next.meta.stateVersion,
  });
  return { statusCode: 200, body: toRunView(next, now) };
}

/** The run with a competing order's units set aside, or the problem with it. */
export function applyCompetingOrder(
  previous: StoredRun,
  request: CompetingOrderRequest,
  requestId: string,
  now: Date,
): StoredRun | { problem: string } {
  const { meta } = previous;
  const minute = roundMinute(simMinuteAt(meta.clock, now.getTime()));
  if (minute >= HORIZON_MINUTE) {
    return { problem: "The simulated day is over. Reset the run first." };
  }
  const at = now.toISOString();
  let seq = meta.eventSeq;
  const record: Recorder = (e) => ({ seq: ++seq, at, ...e });
  const { snapshot, events } = settle(previous, minute, record);
  const row = snapshot.stock.find(
    (x) => x.warehouseId === request.warehouseId && x.skuId === request.skuId,
  );
  const place =
    snapshot.locations.find((l) => l.id === request.warehouseId)?.name ??
    request.warehouseId;
  if (!row) {
    return { problem: `${place} does not stock ${request.skuId}` };
  }
  if (row.available < request.units) {
    return {
      problem: `${place} has only ${row.available} units on the shelf`,
    };
  }
  row.available -= request.units;
  row.reserved += request.units;
  events.push(
    record({
      kind: "competing-order",
      minute,
      locationId: request.warehouseId,
      skuId: request.skuId,
      units: request.units,
      eventId: request.eventId,
      requestId,
    }),
  );
  return {
    meta: {
      ...meta,
      stateVersion: meta.stateVersion + 1,
      settledMinute: minute,
      eventSeq: seq,
    },
    snapshot,
    events: [...previous.events, ...events],
    ...keptReceipts(previous),
  };
}
