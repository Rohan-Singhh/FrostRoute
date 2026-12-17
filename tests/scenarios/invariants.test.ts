import { describe, expect, it } from "vitest";
import type { NetworkSnapshot } from "../../packages/contracts/src/index";
import {
  advanceTo,
  applyPlan,
  orderRecovery,
  rejectionsFor,
  tripMates,
  validateNetwork,
} from "../../packages/engine/src/index";
import { loadFixture } from "../../apps/api/src/fixtures";
import {
  POLICIES,
  benchmarkContext,
  benchmarkFixture,
  benchmarkSpace,
  generateScenario,
  percentile,
  runBenchmark,
  runPolicies,
  scenarioStart,
  type Outcome,
  type Policy,
  type Scenario,
} from "../../scripts/lib/benchmark";
import {
  CLOSURE_ID,
  WORKED_MINUTE,
  workedExample,
  workedOps,
  workedRates,
} from "../fixtures/workedExample";
import corridorRoads from "../../data/roads.json";

/**
 * The benchmark's guarantees. Policy mechanics are checked first on the
 * small worked example (synthetic network, test-only rates), where every
 * rupee can be worked out by hand; then on the larger benchmark fixture,
 * which asserts relationships and invariants, never magic numbers.
 */

const workedCtx = () => ({ rates: workedRates(), ops: workedOps() });
const of = (outcomes: Outcome[], p: Policy) =>
  outcomes.find((o) => o.policy === p)!;
const clean = (o: Outcome) => {
  expect(o.violations, o.policy).toEqual({
    ledger: 0,
    invalidState: 0,
    closedRoad: 0,
    madeLate: 0,
    forecast: 0,
    execution: 0,
  });
  expect(o.applyFailures, o.policy).toEqual([]);
};
const run = (s: NetworkSnapshot) =>
  runPolicies(advanceTo(s, WORKED_MINUTE).snapshot, WORKED_MINUTE, workedCtx());

describe("small scenarios: the worked example", () => {
  it("scores each policy's executed day: waiting Rs 3,100, fastest routing Rs 2,440, network recovery Rs 1,807", () => {
    const { atRisk, outcomes } = run(workedExample());
    expect(atRisk).toEqual(["ORD-1"]);
    const cost = Object.fromEntries(
      POLICIES.map((p) => [p, of(outcomes, p).costPaise]),
    );
    // 6 idle hours x Rs 100 + 5 late hours x Rs 500.
    // 120 extra km x Rs 12 + 2 late hours x Rs 500.
    // The substitution's itemised Rs 1,807, and the order arrives on time.
    expect(cost).toEqual({
      waiting: 310_000,
      fastest: 244_000,
      network: 180_700,
    });
    expect(of(outcomes, "waiting").choices[0]!.strategy).toBe("wait");
    expect(of(outcomes, "fastest").choices[0]!.strategy).toBe("detour");
    expect(of(outcomes, "network").choices[0]!.strategy).toBe("substitute");
    expect(of(outcomes, "waiting").extraMetres).toBe(0);
    expect(of(outcomes, "fastest").extraMetres).toBe(120_000);
    expect(of(outcomes, "network").extraMetres).toBe(30_000);
    // Truck 1 is 5 h late waiting and 2 h late on the detour; Truck 2 delivers on time.
    expect(of(outcomes, "waiting").minutesLate).toBe(300);
    expect(of(outcomes, "fastest").minutesLate).toBe(120);
    expect(of(outcomes, "network").minutesLate).toBe(0);
    for (const o of outcomes) {
      expect(o.costPartial).toBe(false);
      expect(o.unfulfilled).toBe(0);
      clean(o);
    }
  });

  it("waiting wins when the closure lifts soon: the faster detour costs more, and network recovery chooses to wait", () => {
    const s = workedExample();
    s.disruptions[0]!.endMinute = 500;
    const { outcomes } = run(s);
    const waiting = of(outcomes, "waiting");
    const fastest = of(outcomes, "fastest");
    const network = of(outcomes, "network");
    expect(fastest.choices[0]!.strategy).toBe("detour");
    expect(fastest.minutesLate).toBeLessThan(waiting.minutesLate);
    expect(waiting.costPaise).toBeLessThan(fastest.costPaise);
    expect(network.choices[0]!.strategy).toBe("wait");
    expect(network.costPaise).toBe(waiting.costPaise);
    for (const o of outcomes) clean(o);
  });

  it("reports no possible recovery when every road is shut for the day and the spare stock is taken", () => {
    const s = workedExample();
    s.disruptions[0]!.endMinute = 1440;
    s.disruptions.push({
      ...s.disruptions[0]!,
      id: "00000000-0000-4000-8000-00000000c10e",
      edgeIds: ["E-YNR-SML"],
    });
    // A competing order has reserved all of Warehouse D's free stock.
    const d = s.stock.find((r) => r.warehouseId === "WH-D")!;
    d.reserved += d.available;
    d.available = 0;
    expect(s.disruptions[0]!.id).toBe(CLOSURE_ID);
    const at = advanceTo(s, WORKED_MINUTE).snapshot;
    const plans = orderRecovery(at, "ORD-1", WORKED_MINUTE, workedCtx())!;
    expect(plans.options.length).toBeGreaterThan(0);
    expect(plans.options.every((o) => !o.feasible)).toBe(true);

    const { outcomes } = run(s);
    for (const o of outcomes) {
      expect(o.noPlan).toEqual(["ORD-1"]);
      expect(o.unfulfilledIds).toEqual(["ORD-1"]);
      expect(o.costPaise).toBe(of(outcomes, "waiting").costPaise);
      expect(o.lateIsLowerBound).toBe(true);
      clean(o);
    }
  });
});

describe("the larger benchmark fixture", () => {
  it("has 5 warehouses, 15 trucks and 30 orders on the corridor's own roads, with new places only at existing junctions", () => {
    const s = benchmarkFixture();
    expect(validateNetwork(s)).toEqual([]);
    expect(s.warehouses).toHaveLength(5);
    expect(s.vehicles).toHaveLength(15);
    expect(s.orders).toHaveLength(30);

    const junctions = new Map(corridorRoads.junctions.map((j) => [j.id, j]));
    const places = new Map(s.locations.map((l) => [l.id, l]));
    expect(s.roads.edges.map((e) => e.id)).toEqual(
      corridorRoads.edges.map((e) => e.id),
    );
    for (const e of s.roads.edges) {
      const original = corridorRoads.edges.find((x) => x.id === e.id)!;
      expect(e.lengthMetres).toBe(original.lengthMetres);
      expect(e.travelMinutes).toBe(original.travelMinutes);
      expect(e.coordinates).toEqual(original.coordinates);
      for (const [now, was] of [
        [e.from, original.from],
        [e.to, original.to],
      ] as const) {
        if (now === was) continue;
        // A junction that became a place keeps its exact position.
        const j = junctions.get(was)!;
        const p = places.get(now)!;
        expect([p.lat, p.lng]).toEqual([j.lat, j.lng]);
      }
    }
    expect(s.roads.junctions.length).toBe(corridorRoads.junctions.length - 2);
  });

  it("leaves the demo corridor alone: it carries one load per truck, so the shared-truck rules never apply to it", () => {
    const s = loadFixture("winter-corridor")!.snapshot;
    expect(s.vehicles).toHaveLength(4);
    for (const x of s.shipments) expect(tripMates(s, x)).toEqual([]);
  });

  it("moves a shared truck as one: a detour takes every load aboard, and a plan may not split the truck", () => {
    const base = benchmarkFixture();
    const sc: Scenario = {
      index: 0,
      kind: "typical",
      minute: 240,
      fog: [
        {
          zoneId: "FOG-AGE",
          startMinute: 240,
          endMinute: 1000,
          effect: { type: "closure" },
        },
      ],
      competing: null,
    };
    const s = scenarioStart(base, sc);
    const ctx = benchmarkContext();
    const truck = s.shipments.filter((x) => x.vehicleId === "TRK-11");
    expect(truck).toHaveLength(4);
    const plans = orderRecovery(s, "ORD-21", 240, ctx)!;
    const detour = plans.options.find(
      (o) => o.strategy === "detour" && o.feasible,
    )!;
    expect(detour.changes.reroutes.map((r) => r.shipmentId).sort()).toEqual(
      truck.map((x) => x.id).sort(),
    );
    expect(detour.orderIds).toEqual(["ORD-21"]);
    expect(detour.arrivals.map((a) => a.orderId).sort()).toEqual(
      truck.map((x) => x.orderId!).sort(),
    );
    // Taking the load off for one order is not offered.
    expect(
      plans.notOffered.find((n) => n.strategy === "substitute")?.reason,
    ).toMatch(/also carries 3 other orders' loads/);
    // Moving only one load would split the truck.
    const one = {
      ...detour,
      changes: {
        ...detour.changes,
        reroutes: detour.changes.reroutes.slice(0, 1),
      },
    };
    expect(rejectionsFor(s, one, ctx.ops).map((r) => r.message)).toContain(
      "Truck 11 also carries other orders' loads on this trip; a plan must move them together.",
    );
    const applied = applyPlan(s, detour, ctx.ops);
    expect(applied.ok).toBe(true);
    if (applied.ok) {
      expect(validateNetwork(applied.snapshot)).toEqual([]);
      const routes = applied.snapshot.shipments
        .filter((x) => x.vehicleId === "TRK-11")
        .map((x) => x.route.join());
      expect(new Set(routes).size).toBe(1);
    }
  });

  it("draws each scenario from its seed and index alone, within the scenario space", () => {
    const space = benchmarkSpace();
    expect(generateScenario(17, 5)).toEqual(generateScenario(17, 5));
    expect(generateScenario(17, 5)).not.toEqual(generateScenario(18, 5));
    for (let i = 0; i < 200; i++) {
      const sc = generateScenario(17, i);
      expect(sc.minute).toBeGreaterThanOrEqual(space.decisionMinute.min);
      expect(sc.minute).toBeLessThanOrEqual(space.decisionMinute.max);
      for (const f of sc.fog) {
        expect(f.startMinute).toBeGreaterThanOrEqual(sc.minute);
        expect(f.endMinute).toBeGreaterThan(f.startMinute);
        expect(f.endMinute).toBeLessThanOrEqual(1440);
      }
    }
  });

  it("on a seeded sample, every policy conserves stock, respects hard constraints and arrives as forecast, and a rerun repeats every non-timing result", () => {
    const first = runBenchmark({ runs: 12, seed: 17 });
    const again = runBenchmark({ runs: 12, seed: 17 });
    expect(again.digest).toBe(first.digest);
    expect(again.scenarios).toEqual(first.scenarios);
    expect(first.counts.failures).toBe(0);
    for (const r of first.scenarios) {
      for (const o of r.outcomes) clean(o);
      // The engine's plan never leaves more orders undelivered than waiting.
      expect(of(r.outcomes, "network").unfulfilled).toBeLessThanOrEqual(
        of(r.outcomes, "waiting").unfulfilled,
      );
    }
    // Runs the benchmark twice: about 3 s locally, over 5 s on CI runners.
  }, 60_000);

  it("includes days where nothing can be recovered, and keeps every invariant on them", () => {
    const base = benchmarkFixture();
    const ctx = benchmarkContext();
    const severe = Array.from({ length: 200 }, (_, i) =>
      generateScenario(17, i),
    ).find((sc) => sc.kind === "severe")!;
    const { outcomes } = runPolicies(
      scenarioStart(base, severe),
      severe.minute,
      ctx,
    );
    expect(of(outcomes, "network").noPlan.length).toBeGreaterThan(0);
    for (const o of outcomes) {
      expect(o.unfulfilled).toBeGreaterThan(0);
      clean(o);
    }
  });

  it("reports the 95th percentile by nearest rank", () => {
    const times = Array.from({ length: 20 }, (_, i) => i + 1);
    expect(percentile(times, 95)).toBe(19);
    expect(percentile(times, 50)).toBe(10);
    expect(percentile([], 95)).toBe(0);
  });
});
