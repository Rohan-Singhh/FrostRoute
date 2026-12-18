import { describe, expect, it } from "vitest";
import {
  HORIZON_MINUTE,
  MAX_PLANS_PER_ORDER,
  type NetworkSnapshot,
  type RecoveryOption,
} from "../../packages/contracts/src/index";
import {
  advanceTo,
  compareOptions,
  orderPlans,
  planSet,
  planStops,
  withPenalties,
  type RecoveryContext,
} from "../../packages/engine/src/index";
import {
  CLOSURE_ID,
  WORKED_MINUTE,
  workedExample,
  workedOps,
  workedRates,
} from "../fixtures/workedExample";

/**
 * Turning costed options into a dispatcher's decision, on the owner's worked
 * example (synthetic network, test-only rates), where every figure can be
 * checked by hand. Passing-truck pickup and split are off here because the
 * example has no passing truck and D can send the whole load.
 */

const SUBSTITUTE = "substitute:SHP-1:WH-B:WH-D";
const DETOUR = "detour:SHP-1:E-BX-B.E-B-YNR.E-YNR-SML.E-SML-C";
const WAIT = "wait:SHP-1";

const ctx = (replenishment = 0): RecoveryContext => ({
  rates: workedRates(replenishment),
  ops: workedOps(),
});

const at = (s: NetworkSnapshot) => advanceTo(s, WORKED_MINUTE).snapshot;

function plansFor(
  s = workedExample(),
  /** Paise per unit replenished: 700 is Rs 700 for the 100 units. */
  replenishment = 0,
  penalties: { orderId: string; paisePerHour: number }[] = [],
) {
  const set = planSet(at(s), WORKED_MINUTE, ctx(replenishment), penalties);
  expect(set.orders).toHaveLength(1);
  return { set, order: set.orders[0]! };
}

describe("ranking the worked example's plans", () => {
  it("recommends D supplying C as the best evaluated plan, with definitive savings against waiting", () => {
    const { set, order } = plansFor();
    const c = order.comparison;
    expect(c.recommendedId).toBe(SUBSTITUTE);
    expect(c.options.slice(0, 3).map((o) => o.id)).toEqual([
      SUBSTITUTE,
      DETOUR,
      WAIT,
    ]);
    expect(c.partial).toBe(false);
    expect(order.baselineId).toBe(WAIT);
    // Rs 3,100 - Rs 1,807 and Rs 3,100 - Rs 2,440.
    expect(order.againstBaseline).toEqual([
      { optionId: SUBSTITUTE, paise: 129_300, definitive: true },
      { optionId: DETOUR, paise: 66_000, definitive: true },
    ]);
    expect(order.review).toBeNull();
    expect(set.evaluated).toBe(c.options.length);
    expect(order.omitted).toBe(0);
  });

  it("lists what each plan changes: the stops, and the stock it moves", () => {
    const { order } = plansFor();
    const stops = (id: string) =>
      order.stops.find((x) => x.optionId === id)!.stops;
    // Waiting changes no stop: the truck keeps its route and holds.
    expect(stops(WAIT)).toEqual([]);
    expect(stops(DETOUR)).toEqual([
      {
        vehicleId: "TRK-1",
        nodeId: "J-BX",
        action: "new-route",
        units: 100,
        via: ["WH-B", "J-YNR", "J-SML"],
      },
    ]);
    expect(stops(SUBSTITUTE)).toEqual([
      {
        vehicleId: "TRK-1",
        nodeId: "WH-B",
        action: "store",
        units: 100,
        insteadOfId: "CUST-C",
      },
      { vehicleId: "TRK-2", nodeId: "WH-D", action: "load", units: 100 },
      { vehicleId: "TRK-2", nodeId: "CUST-C", action: "deliver", units: 100 },
    ]);
    const preview = order.previews.find((p) => p.optionId === SUBSTITUTE)!;
    const row = (wh: string) =>
      preview.stock.find((r) => r.warehouseId === wh)!;
    expect(row("WH-B").with.stored - row("WH-B").without.stored).toBe(100);
    expect(row("WH-D").without.available - row("WH-D").with.available).toBe(
      100,
    );
    expect(preview.totalUnits.before).toBe(preview.totalUnits.after);
  });

  it("with Rs 700 replenishment the detour wins by Rs 67, though it arrives later", () => {
    const { order } = plansFor(workedExample(), 700);
    const c = order.comparison;
    expect(c.recommendedId).toBe(DETOUR);
    expect(c.savings[0]).toEqual({
      optionId: SUBSTITUTE,
      paise: 6_700,
      partial: false,
    });
    const detour = c.options.find((o) => o.id === DETOUR)!;
    expect(detour.arrivals[0]!.minutesLate).toBe(120);
  });

  it("a higher late penalty changes the winner back to the on-time plan", () => {
    // At Rs 600 an hour the detour's 2 late hours cost Rs 1,200: Rs 2,640 in
    // all, more than the substitution's Rs 2,507.
    const { order } = plansFor(workedExample(), 700, [
      { orderId: "ORD-1", paisePerHour: 60_000 },
    ]);
    const c = order.comparison;
    expect(c.recommendedId).toBe(SUBSTITUTE);
    expect(c.options.find((o) => o.id === DETOUR)!.totalPaise).toBe(264_000);
    expect(c.savings.find((x) => x.optionId === DETOUR)!.paise).toBe(13_300);
  });

  it("never changes the snapshot it is given, what-if penalties included", () => {
    const s = at(workedExample());
    const before = structuredClone(s);
    planSet(s, WORKED_MINUTE, ctx(), [{ orderId: "ORD-1", paisePerHour: 1 }]);
    expect(s).toEqual(before);
    const priced = withPenalties(s, [{ orderId: "ORD-1", paisePerHour: 1 }]);
    expect(priced.orders[0]!.latePenaltyPaisePerHour).toBe(1);
    expect(s.orders[0]!.latePenaltyPaisePerHour).toBe(50_000);
  });

  it("explains the constraints and asks for dispatch review when every plan fails", () => {
    const s = workedExample();
    // Both roads into C close until the day ends, and D has no free stock.
    s.disruptions.push({
      ...s.disruptions[0]!,
      id: "00000000-0000-4000-8000-0000000c1d5e",
      edgeIds: ["E-D-C", "E-SML-C"],
      endMinute: HORIZON_MINUTE,
    });
    s.stock.find((r) => r.warehouseId === "WH-D")!.available = 0;
    const { order } = plansFor(s);
    const c = order.comparison;
    expect(c.recommendedId).toBeNull();
    expect(c.options.every((o) => !o.feasible)).toBe(true);
    expect(order.baselineId).toBeNull();
    expect(order.againstBaseline).toEqual([]);
    expect(order.review!.message).toMatch(
      /^None of the \d+ plans? evaluated can deliver the order of 100 cartons for Customer C today\. A dispatcher should review it/,
    );
    expect(order.review!.constraints).toEqual(
      expect.arrayContaining([
        "Would not arrive before the simulated day ends.",
        "Warehouse D has 0 cartons available; the plan needs 100.",
      ]),
    );
    // Each reason once.
    expect(new Set(order.review!.constraints).size).toBe(
      order.review!.constraints.length,
    );
    expect(s.disruptions[0]!.id).toBe(CLOSURE_ID);
  });

  it("repeating an identical input gives the same ranking, in any input order", () => {
    const first = plansFor().set;
    const second = plansFor().set;
    expect(second).toEqual(first);
    const options = first.orders[0]!.comparison.options;
    const ids = options.map((o) => o.id);
    for (const shuffled of [
      [...options].reverse(),
      [...options.slice(1), options[0]!],
      [options[2]!, options[0]!, ...options.slice(3), options[1]!],
    ]) {
      const c = compareOptions(
        "ORD-1",
        WORKED_MINUTE,
        shuffled,
        0,
        [],
        ["ORD-1"],
      );
      expect(c.options.map((o) => o.id)).toEqual(ids);
    }
  });

  it("keeps a bounded number of plans per order, best first, and counts the rest", () => {
    const s = at(workedExample());
    const real = plansFor().order.comparison.options[0]!;
    const many: RecoveryOption[] = Array.from(
      { length: MAX_PLANS_PER_ORDER + 3 },
      (_, i) => ({
        ...real,
        id: `detour:SHP-1:X${String(i).padStart(2, "0")}`,
        strategy: "detour",
        feasible: false,
        rejections: [{ code: "no-route", message: `Made-up reason ${i}.` }],
      }),
    );
    const c = compareOptions("ORD-1", WORKED_MINUTE, many);
    const bounded = orderPlans(s, c, workedOps());
    expect(bounded.omitted).toBe(3);
    expect(bounded.comparison.options).toHaveLength(MAX_PLANS_PER_ORDER);
    expect(bounded.comparison.options.at(-1)!.id).toBe("detour:SHP-1:X11");
    expect(bounded.review!.constraints).toHaveLength(MAX_PLANS_PER_ORDER);
  });

  it("names the stops of a plan that only changes roads, from the next node", () => {
    const s = at(workedExample());
    const detour = plansFor().order.comparison.options.find(
      (o) => o.id === DETOUR,
    )!;
    expect(planStops(s, detour)[0]!.nodeId).toBe(
      detour.changes.reroutes[0]!.fromNodeId,
    );
  });
});
