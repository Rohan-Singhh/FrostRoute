// The recovery benchmark: the same seeded scenarios run through three
// dispatch policies, and each policy's executed outcome is scored over the
// same horizon. scripts/benchmark.ts runs it from the command line; the
// invariants test runs it on small cases and a seeded sample.
//
// Seeded randomness lives here, in the scenario generator, never in the
// engine. Everything is deterministic for a seed except the measured
// computation times, which are reported apart from the results.
import { createHash } from "node:crypto";
import { z } from "zod";
import {
  FixtureSchema,
  HORIZON_MINUTE,
  NetworkSnapshotSchema,
  RateCardSchema,
  RoadNetworkSchema,
  RoadStretchesSchema,
  WarehouseOpsSchema,
  type Disruption,
  type NetworkSnapshot,
  type RecoveryOption,
  type Strategy,
} from "../../packages/contracts/src/index.ts";
import {
  STRATEGY_ORDER,
  advanceTo,
  applyPlan,
  detourPlans,
  edgesInZone,
  orderImpacts,
  orderRecovery,
  penalty,
  priceRoutePlan,
  routeTimeline,
  summarizeInventory,
  tripStart,
  validateNetwork,
  waitPlan,
  type RecoveryContext,
} from "../../packages/engine/src/index.ts";
import corridorRoads from "../../data/roads.json";
import fogScenario from "../../data/scenarios/fog.json";
import corridorRates from "../../data/rates.json";
import corridorStretches from "../../data/road-stretches.json";
import warehouseOps from "../../data/scenarios/warehouse.json";
import benchmarkFile from "../../data/scenarios/benchmark.json";

// ---- The benchmark fixture -------------------------------------------------

const Range = z
  .object({
    min: z.number(),
    max: z.number(),
    step: z.number().positive().optional(),
  })
  .strict();

const ScenarioSpaceSchema = z
  .object({
    note: z.string(),
    decisionMinute: Range.extend({ note: z.string() }).strict(),
    kinds: z.array(
      z
        .object({
          kind: z.enum(["typical", "mild", "severe"]),
          weight: z.number().int().positive(),
          note: z.string(),
        })
        .strict(),
    ),
    typical: z
      .object({
        events: Range,
        startOffsetMinutes: Range,
        durationMinutes: Range,
        closureShare: z.number().min(0).max(1),
        slowdownPercent: Range,
      })
      .strict(),
    mild: z
      .object({
        startOffsetMinutes: Range,
        durationMinutes: Range,
        slowdownPercent: Range,
      })
      .strict(),
    competingOrder: z
      .object({
        probability: z.number().min(0).max(1),
        shareOfAvailable: Range,
        note: z.string(),
      })
      .strict(),
  })
  .strict();
export type ScenarioSpace = z.infer<typeof ScenarioSpaceSchema>;

const BenchmarkFileSchema = z
  .object({
    id: z.string(),
    title: z.string(),
    provenance: z.string(),
    clockStartLabel: z.string(),
    /** Road junctions that become places, keeping their roads and position. */
    junctionsAsPlaces: z.array(
      z.object({ junctionId: z.string(), locationId: z.string() }).strict(),
    ),
    scenarioSpace: ScenarioSpaceSchema,
    snapshot: NetworkSnapshotSchema.omit({
      roads: true,
      fogZones: true,
      disruptions: true,
    }),
  })
  .strict();

let cached: {
  snapshot: NetworkSnapshot;
  space: ScenarioSpace;
  id: string;
} | null = null;

function load() {
  if (cached) return cached;
  const file = BenchmarkFileSchema.parse(benchmarkFile);
  const roads = RoadNetworkSchema.parse(corridorRoads);
  const placeOf = new Map(
    file.junctionsAsPlaces.map((j) => [j.junctionId, j.locationId]),
  );
  for (const { junctionId, locationId } of file.junctionsAsPlaces) {
    const j = roads.junctions.find((x) => x.id === junctionId);
    const l = file.snapshot.locations.find((x) => x.id === locationId);
    if (!j || !l || j.lat !== l.lat || j.lng !== l.lng) {
      throw new Error(
        `Benchmark place ${locationId} must stand exactly on junction ${junctionId}`,
      );
    }
  }
  const at = (node: string) => placeOf.get(node) ?? node;
  const fixture = FixtureSchema.parse({
    id: file.id,
    title: file.title,
    provenance: file.provenance,
    clockStartLabel: file.clockStartLabel,
    snapshot: {
      ...file.snapshot,
      // The corridor's roads, unchanged except that two junctions are now places.
      roads: {
        ...roads,
        junctions: roads.junctions.filter((j) => !placeOf.has(j.id)),
        edges: roads.edges.map((e) => ({
          ...e,
          from: at(e.from),
          to: at(e.to),
        })),
      },
      fogZones: fogScenario.zones,
      disruptions: [],
    },
  });
  const violations = validateNetwork(fixture.snapshot);
  if (violations.length) {
    throw new Error(violations.map((v) => v.message).join("; "));
  }
  cached = {
    snapshot: fixture.snapshot,
    space: file.scenarioSpace,
    id: file.id,
  };
  return cached;
}

/** The larger benchmark network: 5 warehouses, 15 trucks, 30 orders on the corridor's roads. */
export function benchmarkFixture(): NetworkSnapshot {
  return structuredClone(load().snapshot);
}

export function benchmarkSpace(): ScenarioSpace {
  return load().space;
}

/** The corridor's own rate card, road stretches and warehouse operations. */
export function benchmarkContext(): RecoveryContext {
  return {
    rates: RateCardSchema.parse(corridorRates),
    stretches: RoadStretchesSchema.parse(corridorStretches),
    ops: WarehouseOpsSchema.parse(warehouseOps),
  };
}

// ---- Seeded scenarios ------------------------------------------------------

/** FNV-1a: a 32-bit hash of a string, to derive each scenario's own seed. */
function hash32(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** mulberry32: a small seeded generator of numbers in [0, 1). */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const stepped = (r: () => number, range: z.infer<typeof Range>) => {
  const step = range.step ?? 1;
  const n = Math.floor((range.max - range.min) / step) + 1;
  return range.min + Math.floor(r() * n) * step;
};
const pick = <T>(r: () => number, items: readonly T[]): T =>
  items[Math.floor(r() * items.length)]!;

export type FogEffect = Disruption["effect"];

export interface Scenario {
  index: number;
  kind: "typical" | "mild" | "severe";
  /** The minute the fog is announced and every policy decides. */
  minute: number;
  fog: {
    zoneId: string;
    startMinute: number;
    endMinute: number;
    effect: FogEffect;
  }[];
  /** A simulated order outside the network that reserves free stock first. */
  competing: { warehouseId: string; skuId: string; units: number } | null;
}

/**
 * Scenario `index` of a seed. Each scenario has its own generator, derived
 * from the seed and its index, so scenario 7 is the same whether 10 or 1,000
 * are run.
 */
export function generateScenario(seed: number, index: number): Scenario {
  const { snapshot, space } = load();
  const r = seeded(hash32(`frostroute-benchmark:${seed}:${index}`));
  const minute = stepped(r, space.decisionMinute);
  const total = space.kinds.reduce((n, k) => n + k.weight, 0);
  let roll = r() * total;
  const kind = space.kinds.find((k) => (roll -= k.weight) < 0)!.kind;
  const zones = snapshot.fogZones.map((z) => z.id);
  const fog: Scenario["fog"] = [];
  if (kind === "severe") {
    for (const zoneId of zones) {
      fog.push({
        zoneId,
        startMinute: minute,
        endMinute: HORIZON_MINUTE,
        effect: { type: "closure" },
      });
    }
  } else if (kind === "mild") {
    const startMinute = minute + stepped(r, space.mild.startOffsetMinutes);
    fog.push({
      zoneId: pick(r, zones),
      startMinute,
      endMinute: Math.min(
        HORIZON_MINUTE,
        startMinute + stepped(r, space.mild.durationMinutes),
      ),
      effect: {
        type: "slowdown",
        speedPercent: stepped(r, space.mild.slowdownPercent),
      },
    });
  } else {
    const t = space.typical;
    const events = stepped(r, t.events);
    for (let i = 0; i < events; i++) {
      const startMinute = minute + stepped(r, t.startOffsetMinutes);
      const closure = r() < t.closureShare;
      const speedPercent = stepped(r, t.slowdownPercent);
      fog.push({
        zoneId: pick(r, zones),
        startMinute,
        endMinute: Math.min(
          HORIZON_MINUTE,
          startMinute + stepped(r, t.durationMinutes),
        ),
        effect: closure
          ? { type: "closure" }
          : { type: "slowdown", speedPercent },
      });
    }
  }
  let competing: Scenario["competing"] = null;
  if (r() < space.competingOrder.probability) {
    const rows = snapshot.stock.filter((x) => x.available > 0);
    const row = pick(r, rows);
    const share =
      space.competingOrder.shareOfAvailable.min +
      r() *
        (space.competingOrder.shareOfAvailable.max -
          space.competingOrder.shareOfAvailable.min);
    competing = {
      warehouseId: row.warehouseId,
      skuId: row.skuId,
      units: Math.max(1, Math.round(row.available * share)),
    };
  }
  return { index, kind, minute, fog, competing };
}

/** A fixed, valid UUID for a scenario's n-th fog event. */
const fogId = (index: number, n: number) =>
  `${index.toString(16).padStart(8, "0")}-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;

/**
 * The state every policy starts from: the fixture moved on to the decision
 * minute with no fog (nothing has happened yet), then the fog announced at
 * that minute and any competing order's reservation.
 */
export function scenarioStart(
  base: NetworkSnapshot,
  sc: Scenario,
): NetworkSnapshot {
  const s = advanceTo(base, sc.minute).snapshot;
  s.disruptions = sc.fog.flatMap((f, n) => {
    const zone = s.fogZones.find((z) => z.id === f.zoneId)!;
    const edgeIds = edgesInZone(s, zone);
    if (!edgeIds.length) return [];
    return [
      {
        id: fogId(sc.index, n),
        kind: "fog" as const,
        zoneId: f.zoneId,
        edgeIds,
        injectedMinute: sc.minute,
        startMinute: f.startMinute,
        endMinute: f.endMinute,
        effect: f.effect,
        requestDigest: "0".repeat(64),
      },
    ];
  });
  if (sc.competing) {
    const row = s.stock.find(
      (x) =>
        x.warehouseId === sc.competing!.warehouseId &&
        x.skuId === sc.competing!.skuId,
    )!;
    const units = Math.min(row.available, sc.competing.units);
    row.available -= units;
    row.reserved += units;
  }
  return s;
}

// ---- Policies --------------------------------------------------------------

/**
 * - waiting: keep every truck on its planned roads; it holds or drives slowly
 *   through the fog. This is what happens if nobody acts.
 * - fastest: for each order at risk, the road route (planned roads or any
 *   detour) that delivers it soonest without using a closed road, whatever
 *   it costs. Trucks only; no stock moves.
 * - network: the engine's recommended recovery plan for each order at risk:
 *   waiting, detours, warehouse substitution, passing-truck pickup or a split,
 *   ranked by the app's own rules (the same ranking the page shows).
 *
 * Every policy sees the same state, the same fog (announced at the decision
 * minute) and the same permissions. None may accept another order's lateness
 * on a dispatcher's behalf, so a plan that needs explicit approval is skipped.
 * Orders are taken in the same triage order: priority orders first, then by
 * deadline, then by ID; after each plan is applied the orders at risk are
 * worked out again, so a later order sees the stock and trucks an earlier plan
 * took.
 */
export const POLICIES = ["waiting", "fastest", "network"] as const;
export type Policy = (typeof POLICIES)[number];

export const POLICY_NAMES: Record<Policy, string> = {
  waiting: "Waiting",
  fastest: "Fastest feasible routing",
  network: "Network recovery",
};

export interface Choice {
  orderId: string;
  optionId: string | null;
  strategy: Strategy | null;
  /** Orders the decision settles (a shared truck's other loads too). */
  orderIds: string[];
}

interface Decided {
  snapshot: NetworkSnapshot;
  choices: Choice[];
  /** Options whose operating costs (everything but late penalties) are charged. */
  charged: RecoveryOption[];
  /** Each order's arrival as forecast by the last plan that covered it. */
  forecast: Map<string, number>;
  /** Orders with no possible plan at all. */
  noPlan: string[];
  /** Plans the engine called possible that applyPlan then refused. */
  applyFailures: string[];
}

const hasChanges = (o: RecoveryOption) =>
  o.changes.reroutes.length > 0 ||
  o.changes.newShipments.length > 0 ||
  o.changes.stockMoves.length > 0;

/** Each undelivered shipment's planned-roads option for an order. */
function waitOptions(
  s: NetworkSnapshot,
  orderId: string,
  minute: number,
  ctx: RecoveryContext,
): RecoveryOption[] {
  const out: RecoveryOption[] = [];
  for (const x of s.shipments) {
    if (x.orderId !== orderId || x.status === "delivered" || x.handoff) {
      continue;
    }
    const start = tripStart(s, x.id, minute);
    if (start) out.push(priceRoutePlan(s, ctx, start, waitPlan(s, start)));
  }
  return out;
}

const etaFor = (o: RecoveryOption, orderId: string) =>
  o.arrivals.find((a) => a.orderId === orderId)?.eta ?? Infinity;

/** Planned roads and every detour, soonest arrival first. */
function fastestOptions(
  s: NetworkSnapshot,
  orderId: string,
  minute: number,
  ctx: RecoveryContext,
): RecoveryOption[] {
  const out: RecoveryOption[] = [];
  for (const x of s.shipments) {
    if (x.orderId !== orderId || x.status === "delivered" || x.handoff) {
      continue;
    }
    const start = tripStart(s, x.id, minute);
    if (!start) continue;
    out.push(priceRoutePlan(s, ctx, start, waitPlan(s, start)));
    for (const p of detourPlans(s, start).plans) {
      out.push(priceRoutePlan(s, ctx, start, p));
    }
  }
  return out.sort(
    (a, b) =>
      Number(b.feasible) - Number(a.feasible) ||
      etaFor(a, orderId) - etaFor(b, orderId) ||
      a.totalPaise - b.totalPaise ||
      STRATEGY_ORDER[a.strategy] - STRATEGY_ORDER[b.strategy] ||
      a.id.localeCompare(b.id),
  );
}

function candidates(
  policy: Policy,
  s: NetworkSnapshot,
  orderId: string,
  minute: number,
  ctx: RecoveryContext,
): RecoveryOption[] {
  if (policy === "waiting") return waitOptions(s, orderId, minute, ctx);
  if (policy === "fastest") return fastestOptions(s, orderId, minute, ctx);
  return orderRecovery(s, orderId, minute, ctx)?.options ?? [];
}

/** Orders at risk, in triage order, leaving out those already decided. */
function nextAtRisk(
  s: NetworkSnapshot,
  decided: ReadonlySet<string>,
): string | null {
  const orders = new Map(s.orders.map((o) => [o.id, o]));
  const atRisk = orderImpacts(s)
    .filter((i) => i.status === "threatened" && !decided.has(i.orderId))
    .map((i) => orders.get(i.orderId)!)
    .sort(
      (a, b) =>
        Number(b.priority === "priority") - Number(a.priority === "priority") ||
        a.deadlineMinute - b.deadlineMinute ||
        a.id.localeCompare(b.id),
    );
  return atRisk[0]?.id ?? null;
}

/** One policy's decisions at the decision minute. Pure. */
export function decide(
  policy: Policy,
  start: NetworkSnapshot,
  minute: number,
  ctx: RecoveryContext,
): Decided {
  let s = start;
  const decided = new Set<string>();
  const out: Decided = {
    snapshot: s,
    choices: [],
    charged: [],
    forecast: new Map(),
    noPlan: [],
    applyFailures: [],
  };
  for (let orderId = nextAtRisk(s, decided); orderId;) {
    let chosen: RecoveryOption | null = null;
    for (const o of candidates(policy, s, orderId, minute, ctx)) {
      if (!o.feasible || o.approvals.length) continue;
      if (!hasChanges(o)) {
        chosen = o;
        break;
      }
      const applied = applyPlan(s, o, ctx.ops);
      if (applied.ok) {
        chosen = o;
        s = applied.snapshot;
        break;
      }
      out.applyFailures.push(o.id);
    }
    if (!chosen) out.noPlan.push(orderId);
    // With nothing possible, the trucks keep to their roads: charge that.
    const charged = chosen ?? waitOptions(s, orderId, minute, ctx)[0] ?? null;
    if (charged) out.charged.push(charged);
    if (chosen) {
      for (const a of chosen.arrivals) out.forecast.set(a.orderId, a.eta);
    }
    // A truck is decided as one: its other loads' orders are settled too.
    const covers = [
      orderId,
      ...((chosen ?? charged)?.arrivals.map((a) => a.orderId) ?? []),
    ];
    for (const id of covers) decided.add(id);
    out.choices.push({
      orderId,
      optionId: chosen?.id ?? null,
      strategy: chosen?.strategy ?? null,
      orderIds: [...new Set(covers)].sort(),
    });
    orderId = nextAtRisk(s, decided);
  }
  out.snapshot = s;
  return out;
}

// ---- Executing and scoring -------------------------------------------------

export interface Violations {
  /** The ledger total of a SKU changed at a checkpoint. */
  ledger: number;
  /** validateNetwork found a broken rule at a checkpoint. */
  invalidState: number;
  /** A truck entered a road while fog had it closed. */
  closedRoad: number;
  /** An order not at risk when the policy decided ended late or undelivered. */
  madeLate: number;
  /** An order arrived at a different minute from the plan's forecast. */
  forecast: number;
  /** The simulation refused to move the state on (for example, short stock). */
  execution: number;
}

export interface Outcome {
  policy: Policy;
  choices: Choice[];
  /** Operating costs of the plans followed plus late penalties as executed, in paise. */
  costPaise: number;
  /** Some operating cost is unknown: costPaise counts known costs only. */
  costPartial: boolean;
  opsPaise: number;
  latePaise: number;
  /** An undelivered order's lateness is counted only to the day's end. */
  lateIsLowerBound: boolean;
  onTime: number;
  late: number;
  unfulfilled: number;
  /** The orders not delivered in full by the day's end. */
  unfulfilledIds: string[];
  /** Orders with a hard deadline that arrived late or not at all. */
  hardMissed: number;
  minutesLate: number;
  /** Extra metres charged by the plans followed (the cost model's distance). */
  extraMetres: number;
  /** Change in metres on all trucks' routes, measured from the executed state. */
  routeMetresDelta: number;
  noPlan: string[];
  applyFailures: string[];
  violations: Violations;
  /** The first few violation messages, for the report. */
  notes: string[];
}

const NO_VIOLATIONS: Violations = {
  ledger: 0,
  invalidState: 0,
  closedRoad: 0,
  madeLate: 0,
  forecast: 0,
  execution: 0,
};

function routeMetresOf(s: NetworkSnapshot): number {
  const length = new Map(s.roads.edges.map((e) => [e.id, e.lengthMetres]));
  return s.shipments
    .filter((x) => !x.handoff)
    .reduce(
      (n, x) => n + x.route.reduce((m, id) => m + (length.get(id) ?? 0), 0),
      0,
    );
}

const totals = (s: NetworkSnapshot) =>
  summarizeInventory(s)
    .map((i) => `${i.skuId}:${i.total}`)
    .join(",");

/** Checkpoint minutes: the decision, every whole hour after it, and the day's end. */
function checkpoints(minute: number): number[] {
  const out = [minute];
  for (let m = Math.floor(minute / 60) * 60 + 60; m < HORIZON_MINUTE; m += 60) {
    out.push(m);
  }
  out.push(HORIZON_MINUTE);
  return [...new Set(out)];
}

/**
 * Runs a policy's decided state to the end of the day and scores what
 * happened. `start` is the state before any decision, the same for every
 * policy.
 */
export function execute(
  policy: Policy,
  start: NetworkSnapshot,
  minute: number,
  ctx: RecoveryContext,
  d: Decided,
): Outcome {
  const v: Violations = { ...NO_VIOLATIONS };
  const notes: string[] = [];
  const note = (text: string) => {
    if (notes.length < 5 && !notes.includes(text)) notes.push(text);
  };

  // Stock is conserved and every rule holds at each checkpoint.
  const expected = totals(start);
  let final: NetworkSnapshot = d.snapshot;
  for (const m of checkpoints(minute)) {
    let at: NetworkSnapshot;
    try {
      at = advanceTo(d.snapshot, m).snapshot;
    } catch (err) {
      v.execution++;
      note(`minute ${m}: ${(err as Error).message}`);
      continue;
    }
    if (totals(at) !== expected) {
      v.ledger++;
      note(`minute ${m}: stock ${totals(at)}, expected ${expected}`);
    }
    for (const x of validateNetwork(at)) {
      v.invalidState++;
      note(`minute ${m}: ${x.message}`);
    }
    if (m === HORIZON_MINUTE) final = at;
  }

  // No truck ever enters a road while fog has it closed.
  const closures = final.disruptions.filter((x) => x.effect.type === "closure");
  for (const x of final.shipments) {
    if (x.handoff) continue;
    for (const leg of routeTimeline(final, x).legs) {
      const shut = closures.find(
        (c) =>
          c.edgeIds.includes(leg.edge.id) &&
          c.startMinute <= leg.startMinute + 1e-9 &&
          leg.startMinute < c.endMinute - 1e-9,
      );
      if (shut) {
        v.closedRoad++;
        note(`${x.vehicleId} entered ${leg.edge.id} while it was closed`);
      }
    }
  }

  // Each order as it actually ended the day.
  const before = new Map(orderImpacts(start).map((i) => [i.orderId, i]));
  let onTime = 0;
  let late = 0;
  const unfulfilledIds: string[] = [];
  let hardMissed = 0;
  let minutesLate = 0;
  let latePaise = 0;
  let lowerBound = false;
  for (const o of final.orders) {
    const mine = final.shipments.filter((x) => x.orderId === o.id);
    const units = mine
      .filter((x) => x.status === "delivered")
      .reduce((n, x) => n + x.quantity, 0);
    const full = units >= o.quantity;
    const last = Math.max(0, ...mine.map((x) => x.deliveredMinute ?? 0));
    const lateBy = full
      ? Math.max(0, last - o.deadlineMinute)
      : Math.max(0, HORIZON_MINUTE - o.deadlineMinute);
    if (!full) {
      unfulfilledIds.push(o.id);
      lowerBound = true;
    } else if (lateBy > 0) late++;
    else onTime++;
    if (o.deadlineType === "hard" && (!full || lateBy > 0)) hardMissed++;
    minutesLate += lateBy;
    const b = before.get(o.id);
    const plannedLate = b ? Math.max(0, b.originalEta - o.deadlineMinute) : 0;
    latePaise +=
      penalty(ctx.rates, o.latePenaltyPaisePerHour, lateBy) -
      penalty(ctx.rates, o.latePenaltyPaisePerHour, plannedLate);
    // A policy must not make an order late that the fog alone would not.
    if (b && b.status !== "threatened" && (!full || lateBy > plannedLate)) {
      v.madeLate++;
      note(
        `${o.id} was not at risk but ended ${full ? "late" : "undelivered"}`,
      );
    }
    // With no new fog after the decision, plans arrive exactly as forecast.
    const forecast = d.forecast.get(o.id);
    if (forecast !== undefined) {
      const expectedFull = forecast <= HORIZON_MINUTE;
      if (expectedFull !== full || (full && last !== forecast)) {
        v.forecast++;
        note(
          `${o.id} forecast ${forecast}, executed ${full ? last : "undelivered"}`,
        );
      }
    }
  }

  let opsPaise = 0;
  let costPartial = false;
  let extraMetres = 0;
  for (const o of d.charged) {
    for (const l of o.costs) {
      if (l.kind === "late-penalty") continue;
      if (l.amountPaise === null) costPartial = true;
      else opsPaise += l.amountPaise;
      if (l.kind === "distance") extraMetres += l.quantity;
    }
  }

  return {
    policy,
    choices: d.choices,
    costPaise: opsPaise + latePaise,
    costPartial,
    opsPaise,
    latePaise,
    lateIsLowerBound: lowerBound,
    onTime,
    late,
    unfulfilled: unfulfilledIds.length,
    unfulfilledIds: unfulfilledIds.sort(),
    hardMissed,
    minutesLate,
    extraMetres,
    routeMetresDelta: routeMetresOf(final) - routeMetresOf(start),
    noPlan: d.noPlan,
    applyFailures: d.applyFailures,
    violations: v,
    notes,
  };
}

export interface ScenarioResult {
  scenario: Scenario;
  /** Orders at risk when the policies decide. */
  atRisk: string[];
  outcomes: Outcome[];
}

/** Every policy on one starting state, with each one's decision time. */
export function runPolicies(
  start: NetworkSnapshot,
  minute: number,
  ctx: RecoveryContext,
  now: () => number = () => 0,
): { atRisk: string[]; outcomes: Outcome[]; decideMs: number[] } {
  const atRisk = orderImpacts(start)
    .filter((i) => i.status === "threatened")
    .map((i) => i.orderId)
    .sort();
  const outcomes: Outcome[] = [];
  const decideMs: number[] = [];
  for (const policy of POLICIES) {
    const t0 = now();
    const d = decide(policy, structuredClone(start), minute, ctx);
    decideMs.push(now() - t0);
    outcomes.push(execute(policy, start, minute, ctx, d));
  }
  return { atRisk, outcomes, decideMs };
}

// ---- The benchmark ---------------------------------------------------------

export interface PolicySummary {
  policy: Policy;
  /** Known cost over every scenario, in paise. */
  costPaise: number;
  /** Scenarios whose cost under this policy includes an unknown amount. */
  partialScenarios: number;
  onTime: number;
  late: number;
  unfulfilled: number;
  hardMissed: number;
  minutesLate: number;
  extraMetres: number;
  violations: Violations;
  applyFailures: number;
  /** Orders for which this policy found no possible plan. */
  noPlanOrders: number;
  /** How often each kind of plan was followed. */
  strategies: Record<string, number>;
}

export interface Comparison {
  a: Policy;
  b: Policy;
  /**
   * Scenarios where both costs are complete and both leave the same orders
   * undelivered, so the costs measure the same thing.
   */
  compared: number;
  aCheaper: number;
  ties: number;
  bCheaper: number;
  /** Scenarios not compared because a cost is partial (an unknown rate). */
  partial: number;
  /** Not compared because the policies left different orders undelivered. */
  differentUndelivered: number;
  /** Of those, scenarios where a delivered more orders in full, and where b did. */
  aDeliveredMore: number;
  bDeliveredMore: number;
  /** Total of b's cost minus a's over the compared scenarios, in paise. */
  aSavesPaise: number;
}

export interface BenchmarkResult {
  fixture: string;
  seed: number;
  runs: number;
  ordersPerScenario: number;
  scenarios: ScenarioResult[];
  summary: PolicySummary[];
  comparisons: Comparison[];
  counts: {
    byKind: Record<string, number>;
    nothingAtRisk: number;
    /** Scenarios where network recovery found no possible plan for some order. */
    noPossibleRecovery: number;
    /** Scenarios where network recovery chose to wait for every order at risk. */
    networkWaited: number;
    /** Scenarios where waiting cost strictly less than fastest routing (both complete). */
    waitingBeatsFastest: number;
    /** Scenarios where waiting cost strictly less than network recovery (both complete). */
    waitingBeatsNetwork: number;
    /** Scenarios with any violation, apply failure or forecast mismatch. */
    failures: number;
  };
  examples: {
    waitingWins: number | null;
    noPossibleRecovery: number | null;
    networkSaves: number | null;
  };
  /** SHA-256 of every non-timing result: a rerun must give the same. */
  digest: string;
  /** Decision time per policy in ms, scenario by scenario. Not reproducible. */
  timing: Record<Policy, number[]>;
}

const sumViolations = (v: Violations) =>
  Object.values(v).reduce((n, x) => n + x, 0);

/** Nearest-rank percentile of measured times. */
export function percentile(values: readonly number[], p: number): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[rank - 1]!;
}

function compare(results: ScenarioResult[], a: Policy, b: Policy): Comparison {
  const c: Comparison = {
    a,
    b,
    compared: 0,
    aCheaper: 0,
    ties: 0,
    bCheaper: 0,
    partial: 0,
    differentUndelivered: 0,
    aDeliveredMore: 0,
    bDeliveredMore: 0,
    aSavesPaise: 0,
  };
  for (const r of results) {
    const x = r.outcomes.find((o) => o.policy === a)!;
    const y = r.outcomes.find((o) => o.policy === b)!;
    // An undelivered order's lateness is counted only to the day's end, so
    // costs compare like with like only when the same orders are undelivered.
    if (x.unfulfilledIds.join() !== y.unfulfilledIds.join()) {
      c.differentUndelivered++;
      if (x.unfulfilled < y.unfulfilled) c.aDeliveredMore++;
      if (y.unfulfilled < x.unfulfilled) c.bDeliveredMore++;
      continue;
    }
    if (x.costPartial || y.costPartial) {
      c.partial++;
      continue;
    }
    c.compared++;
    c.aSavesPaise += y.costPaise - x.costPaise;
    if (x.costPaise < y.costPaise) c.aCheaper++;
    else if (x.costPaise > y.costPaise) c.bCheaper++;
    else c.ties++;
  }
  return c;
}

/** The non-timing results, in a stable form, and their digest. */
export function digestOf(
  results: ScenarioResult[],
  seed: number,
  fixture: string,
): string {
  return createHash("sha256")
    .update(JSON.stringify({ fixture, seed, results }))
    .digest("hex");
}

/** Runs scenarios 0..runs-1 of a seed through every policy. */
export function runBenchmark(opts: {
  runs: number;
  seed: number;
  now?: () => number;
  onScenario?: (done: number) => void;
}): BenchmarkResult {
  const { runs, seed, now = () => 0 } = opts;
  const base = benchmarkFixture();
  const ctx = benchmarkContext();
  const scenarios: ScenarioResult[] = [];
  const timing: Record<Policy, number[]> = {
    waiting: [],
    fastest: [],
    network: [],
  };
  for (let i = 0; i < runs; i++) {
    const scenario = generateScenario(seed, i);
    const start = scenarioStart(base, scenario);
    const run = runPolicies(start, scenario.minute, ctx, now);
    POLICIES.forEach((p, k) => timing[p].push(run.decideMs[k]!));
    scenarios.push({ scenario, atRisk: run.atRisk, outcomes: run.outcomes });
    opts.onScenario?.(i + 1);
  }

  const summary = POLICIES.map((policy): PolicySummary => {
    const mine = scenarios.map((r) =>
      r.outcomes.find((o) => o.policy === policy)!,
    );
    const violations = { ...NO_VIOLATIONS };
    const strategies: Record<string, number> = {};
    for (const o of mine) {
      for (const k of Object.keys(violations) as (keyof Violations)[]) {
        violations[k] += o.violations[k];
      }
      for (const c of o.choices) {
        const key = c.strategy ?? "none possible";
        strategies[key] = (strategies[key] ?? 0) + 1;
      }
    }
    const sum = (f: (o: Outcome) => number) =>
      mine.reduce((n, o) => n + f(o), 0);
    return {
      policy,
      costPaise: sum((o) => o.costPaise),
      partialScenarios: sum((o) => Number(o.costPartial)),
      onTime: sum((o) => o.onTime),
      late: sum((o) => o.late),
      unfulfilled: sum((o) => o.unfulfilled),
      hardMissed: sum((o) => o.hardMissed),
      minutesLate: sum((o) => o.minutesLate),
      extraMetres: sum((o) => o.extraMetres),
      violations,
      applyFailures: sum((o) => o.applyFailures.length),
      noPlanOrders: sum((o) => o.noPlan.length),
      strategies,
    };
  });

  const of = (r: ScenarioResult, p: Policy) =>
    r.outcomes.find((o) => o.policy === p)!;
  /** Costs that measure the same thing: all known, same orders undelivered. */
  const complete = (r: ScenarioResult, ...ps: Policy[]) =>
    ps.every((p) => !of(r, p).costPartial) &&
    new Set(ps.map((p) => of(r, p).unfulfilledIds.join())).size === 1;
  const byKind: Record<string, number> = {};
  for (const r of scenarios) {
    byKind[r.scenario.kind] = (byKind[r.scenario.kind] ?? 0) + 1;
  }
  const failed = (r: ScenarioResult) =>
    r.outcomes.some(
      (o) => sumViolations(o.violations) > 0 || o.applyFailures.length > 0,
    );
  const waitingWins = (r: ScenarioResult) =>
    complete(r, "waiting", "fastest") &&
    of(r, "waiting").costPaise < of(r, "fastest").costPaise;
  const noRecovery = (r: ScenarioResult) => of(r, "network").noPlan.length > 0;
  const networkSaves = (r: ScenarioResult) =>
    complete(r, "waiting", "network") &&
    of(r, "network").costPaise < of(r, "waiting").costPaise;
  const first = (f: (r: ScenarioResult) => boolean) =>
    scenarios.find(f)?.scenario.index ?? null;

  const ordersPerScenario = base.orders.length;
  return {
    fixture: load().id,
    seed,
    runs,
    ordersPerScenario,
    scenarios,
    summary,
    comparisons: [
      compare(scenarios, "network", "waiting"),
      compare(scenarios, "network", "fastest"),
      compare(scenarios, "fastest", "waiting"),
    ],
    counts: {
      byKind,
      nothingAtRisk: scenarios.filter((r) => !r.atRisk.length).length,
      noPossibleRecovery: scenarios.filter(noRecovery).length,
      networkWaited: scenarios.filter(
        (r) =>
          r.atRisk.length > 0 &&
          of(r, "network").choices.every((c) => c.strategy === "wait"),
      ).length,
      waitingBeatsFastest: scenarios.filter(waitingWins).length,
      waitingBeatsNetwork: scenarios.filter(
        (r) =>
          complete(r, "waiting", "network") &&
          of(r, "waiting").costPaise < of(r, "network").costPaise,
      ).length,
      failures: scenarios.filter(failed).length,
    },
    examples: {
      waitingWins: first(waitingWins),
      noPossibleRecovery: first(noRecovery),
      networkSaves: first(networkSaves),
    },
    digest: digestOf(scenarios, seed, load().id),
    timing,
  };
}

// ---- Report ------------------------------------------------------------------

const rupees = (paise: number) =>
  `Rs ${(paise / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
const ms = (x: number) => `${x.toFixed(1)} ms`;

/** A plain-text report of a benchmark run. */
export function formatReport(
  r: BenchmarkResult,
  meta: {
    command: string;
    commit: string;
    dirty: boolean;
    elapsedSeconds: number;
  },
): string {
  const lines: string[] = [];
  const add = (s = "") => lines.push(s);
  const total = r.runs * r.ordersPerScenario;
  add(`FrostRoute recovery benchmark (simulated)`);
  add(`command  ${meta.command}`);
  add(
    `commit   ${meta.commit}${meta.dirty ? " with uncommitted changes" : ""}`,
  );
  add(`fixture  ${r.fixture}: ${r.ordersPerScenario} orders per scenario`);
  add(`seed     ${r.seed}`);
  add(
    `sample   ${r.runs} scenarios (${Object.entries(r.counts.byKind)
      .map(([k, n]) => `${n} ${k}`)
      .join(", ")})`,
  );
  add(`digest   ${r.digest}  (every non-timing result; a rerun must match)`);
  add(`elapsed  ${meta.elapsedSeconds.toFixed(1)} s`);
  add();
  for (const s of r.summary) {
    const t = r.timing[s.policy];
    add(`${POLICY_NAMES[s.policy]}`);
    add(
      `  cost (known)      ${rupees(s.costPaise)}${s.partialScenarios ? `, partial in ${s.partialScenarios} scenarios` : ", complete in every scenario"}`,
    );
    add(
      `  orders            ${s.onTime} on time, ${s.late} late, ${s.unfulfilled} unfulfilled of ${total}; ${s.hardMissed} hard deadlines missed; ${s.minutesLate} minutes late in all`,
    );
    add(`  extra km charged  ${(s.extraMetres / 1000).toFixed(1)}`);
    add(
      `  plans followed    ${
        Object.entries(s.strategies)
          .sort((a, b) => a[0].localeCompare(b[0]))
          .map(([k, n]) => `${k} ${n}`)
          .join(", ") || "none"
      }`,
    );
    add(
      `  violations        ${sumViolations(s.violations)} (${Object.entries(
        s.violations,
      )
        .map(([k, n]) => `${k} ${n}`)
        .join(
          ", ",
        )}); plans refused on apply ${s.applyFailures}; orders with no possible plan ${s.noPlanOrders}`,
    );
    add(
      `  decision time     p50 ${ms(percentile(t, 50))}, p95 ${ms(percentile(t, 95))}, max ${ms(Math.max(0, ...t))}`,
    );
    add();
  }
  for (const c of r.comparisons) {
    add(
      `${POLICY_NAMES[c.a]} against ${POLICY_NAMES[c.b]}: compared in ${c.compared} scenarios (costs complete, same orders undelivered): cheaper in ${c.aCheaper}, tied in ${c.ties}, dearer in ${c.bCheaper}; total saving ${rupees(c.aSavesPaise)}. Not compared: ${c.partial} with an unknown cost, ${c.differentUndelivered} with different orders undelivered (${POLICY_NAMES[c.a]} delivered more in ${c.aDeliveredMore}, ${POLICY_NAMES[c.b]} in ${c.bDeliveredMore}).`,
    );
  }
  add();
  add(`scenarios with nothing at risk           ${r.counts.nothingAtRisk}`);
  add(`network recovery waited for every order  ${r.counts.networkWaited}`);
  add(
    `waiting cheaper than fastest routing     ${r.counts.waitingBeatsFastest} (first: ${r.examples.waitingWins ?? "none"})`,
  );
  add(
    `waiting cheaper than network recovery    ${r.counts.waitingBeatsNetwork}`,
  );
  add(
    `no possible recovery for some order      ${r.counts.noPossibleRecovery} (first: ${r.examples.noPossibleRecovery ?? "none"})`,
  );
  add(
    `network recovery cheaper than waiting    first: ${r.examples.networkSaves ?? "none"}`,
  );
  add(`failures                                 ${r.counts.failures}`);
  return lines.join("\n");
}
