import { describe, expect, it } from "vitest";
import {
  RateCardSchema,
  RoadStretchesSchema,
  type NetworkSnapshot,
  type RecoveryOption,
} from "../../packages/contracts/src/index";
import {
  NO_CHANGE,
  charge,
  compareOptions,
  divRound,
  penalty,
  priceDraft,
  priceQuantities,
  recoveryFor,
  rejectionsFor,
  routeRejections,
  shipmentOptions,
  simplePaths,
  tollMetres,
  totalOf,
  tripStart,
  type OptionDraft,
  type RecoveryContext,
} from "../../packages/engine/src/index";
import { synthetic } from "../fixtures/synthetic";
import {
  WORKED_MINUTE,
  workedExample,
  workedRates,
} from "../fixtures/workedExample";
import corridorRates from "../../data/rates.json";
import stretches from "../../data/road-stretches.json";

/**
 * Pricing rules on the synthetic network with the worked example's test-only
 * rates, so every figure can be checked by hand.
 */

const ctx = (replenishment = 0): RecoveryContext => ({
  rates: workedRates(replenishment),
});

const options = (s: NetworkSnapshot, minute = WORKED_MINUTE, c = ctx()) =>
  shipmentOptions(s, "SHP-1", minute, c).options;
const byStrategy = (list: RecoveryOption[], strategy: string) =>
  list.filter((o) => o.strategy === strategy);
const amounts = (o: RecoveryOption) =>
  Object.fromEntries(o.costs.map((l) => [l.kind, l.amountPaise]));

/**
 * The worked example's third plan: store the incoming load at B and supply C
 * from D's surplus with Truck 2. Its strategy arrives in a later checkpoint;
 * here its quantities are priced exactly as the example states them.
 */
function substitution(s: NetworkSnapshot, c: RecoveryContext) {
  const draft: OptionDraft = {
    id: "substitute:ORD-1:WH-D",
    strategy: "substitute",
    title: "Store the load at Warehouse B and supply Customer C from D",
    orderIds: ["ORD-1"],
    changes: {
      reroutes: [],
      newShipments: [
        {
          orderId: "ORD-1",
          skuId: "SKU-BLANKET",
          quantity: 100,
          originId: "WH-D",
          destinationId: "CUST-C",
          vehicleId: "TRK-2",
          route: ["E-D-C"],
          departMinute: 416,
        },
      ],
      stockMoves: [
        {
          warehouseId: "WH-D",
          skuId: "SKU-BLANKET",
          units: 100,
          from: "available",
          to: "reserved",
        },
      ],
    },
    // 30 minutes of extra elapsed time: inside the hour of slack.
    arrivals: [
      {
        orderId: "ORD-1",
        plannedEta: 500,
        eta: 530,
        minutesLate: 0,
        plannedMinutesLate: 0,
      },
    ],
    waitingMinutes: 0,
    warnings: [],
    quantities: {
      ...NO_CHANGE,
      distance: [
        { vehicleId: "TRK-1", metres: 10_000 },
        { vehicleId: "TRK-2", metres: 20_000 },
      ],
      handledUnits: 100,
      storedUnitDays: 100,
      dispatchedUnits: 100,
      vehicleTrips: 1,
      replenishedUnits: 100,
      late: [{ orderId: "ORD-1", minutesLate: 0, plannedMinutesLate: 0 }],
    },
  };
  return priceDraft(s, c, draft);
}

describe("the worked example", () => {
  it("waits 6 h at the hub: 6 x Rs 100 + 5 late hours x Rs 500 = Rs 3,100", () => {
    const [wait] = byStrategy(options(workedExample()), "wait");
    expect(wait!.title).toBe(
      "Wait at Hub H until the road reopens, then continue as planned",
    );
    expect(wait!.waitingMinutes).toBe(360);
    expect(wait!.arrivals).toEqual([
      {
        orderId: "ORD-1",
        plannedEta: 500,
        eta: 860,
        minutesLate: 300,
        plannedMinutesLate: 0,
      },
    ]);
    expect(amounts(wait!)).toEqual({
      waiting: 60_000,
      "late-penalty": 250_000,
    });
    expect(wait!.totalPaise).toBe(310_000);
    expect(wait!.partial).toBe(false);
  });

  it("detours via YNR and SML: 120 extra km x Rs 12 + 2 late hours x Rs 500 = Rs 2,440", () => {
    const detours = byStrategy(options(workedExample()), "detour");
    expect(detours).toHaveLength(1);
    const d = detours[0]!;
    expect(d.changes.reroutes).toEqual([
      {
        shipmentId: "SHP-1",
        vehicleId: "TRK-1",
        fromNodeId: "WH-B",
        fromMinute: 147,
        route: ["E-B-YNR", "E-YNR-SML", "E-SML-C"],
      },
    ]);
    // 3 hours longer than the planned 500.
    expect(d.arrivals[0]!.eta).toBe(680);
    expect(d.costs.map((l) => [l.kind, l.quantity, l.amountPaise])).toEqual([
      ["distance", 120_000, 144_000],
      ["late-penalty", 120, 100_000],
    ]);
    expect(d.totalPaise).toBe(244_000);
  });

  it("stores at B and supplies from D: Rs 120 + 250 + 22 + 375 + 800 + 240 = Rs 1,807", () => {
    const sub = substitution(workedExample(), ctx());
    expect(sub.costs.map((l) => [l.kind, l.amountPaise])).toEqual([
      ["distance", 12_000],
      ["distance", 24_000],
      ["handling", 25_000],
      ["storage", 2_200],
      ["dispatch", 37_500],
      ["vehicle", 80_000],
      ["replenishment", 0],
    ]);
    expect(sub.totalPaise).toBe(180_700);
    expect(sub.feasible).toBe(true);
  });

  it("recommends D supplying C, saving Rs 1,293 against waiting and Rs 633 against the detour", () => {
    const s = workedExample();
    const c = compareOptions("ORD-1", WORKED_MINUTE, [
      ...options(s),
      substitution(s, ctx()),
    ]);
    expect(c.recommendedId).toBe("substitute:ORD-1:WH-D");
    expect(c.partial).toBe(false);
    expect(c.savings).toEqual([
      {
        optionId: "detour:SHP-1:E-B-YNR.E-YNR-SML.E-SML-C",
        paise: 63_300,
        partial: false,
      },
      { optionId: "wait:SHP-1", paise: 129_300, partial: false },
    ]);
  });

  it("with Rs 700 of replenishment the substitution costs Rs 2,507 and the detour wins by Rs 67", () => {
    const s = workedExample();
    const sub = substitution(s, ctx(700));
    expect(sub.totalPaise).toBe(250_700);
    const c = compareOptions("ORD-1", WORKED_MINUTE, [
      ...options(s, WORKED_MINUTE, ctx(700)),
      sub,
    ]);
    expect(c.recommendedId).toBe("detour:SHP-1:E-B-YNR.E-YNR-SML.E-SML-C");
    expect(c.savings[0]).toEqual({
      optionId: "substitute:ORD-1:WH-D",
      paise: 6_700,
      partial: false,
    });
  });

  it("rejects the substitution entirely when D loses its available stock", () => {
    const s = workedExample();
    s.stock.find((r) => r.warehouseId === "WH-D")!.available = 0;
    const sub = substitution(s, ctx());
    expect(sub.feasible).toBe(false);
    expect(sub.rejections).toEqual([
      {
        code: "stock-short",
        message: "Warehouse D has 0 units available; the plan needs 100.",
      },
    ]);
    const c = compareOptions("ORD-1", WORKED_MINUTE, [...options(s), sub]);
    expect(c.recommendedId).toBe("detour:SHP-1:E-B-YNR.E-YNR-SML.E-SML-C");
    expect(c.options.at(-1)!.id).toBe("substitute:ORD-1:WH-D");
    expect(c.savings.map((x) => x.optionId)).toEqual(["wait:SHP-1"]);
  });
});

describe("pricing rules", () => {
  it("zero disruption returns zero incremental cost", () => {
    const s = synthetic();
    for (const minute of [0, 130, 260, 350]) {
      const [wait] = byStrategy(options(s, minute), "wait");
      expect(wait!.title).toBe("Keep to the planned route");
      expect(wait!.costs).toEqual([]);
      expect(wait!.totalPaise).toBe(0);
      expect(wait!.arrivals[0]!.eta).toBe(wait!.arrivals[0]!.plannedEta);
    }
    // Nothing is at risk, so nothing is proposed.
    expect(recoveryFor(s, 130, ctx())).toEqual([]);
  });

  it("never routes a detour through a closed road", () => {
    const s = workedExample();
    for (const o of options(s)) {
      for (const r of o.changes.reroutes)
        expect(r.route).not.toContain("E-H-D");
    }
    // Close the only other way too: waiting is the one option left.
    s.disruptions.push({
      ...s.disruptions[0]!,
      id: "00000000-0000-4000-8000-0000000000b2",
      edgeIds: ["E-B-YNR"],
      // Announced now, closing later: still ruled out.
      startMinute: 400,
      endMinute: 500,
    });
    expect(options(s).map((o) => o.strategy)).toEqual(["wait"]);
    expect(routeRejections(s, ["E-B-KNL", "E-KNL-H", "E-H-D"], 147)).toEqual([
      {
        code: "road-closed",
        message: "Uses Road H-D, which fog has closed.",
        untilMinute: 664,
      },
    ]);
    // Once the closure has lifted the road is usable again.
    expect(routeRejections(s, ["E-H-D"], 664)).toEqual([]);
    const through = rejectionsFor(s, {
      strategy: "detour",
      changes: {
        reroutes: [
          {
            shipmentId: "SHP-1",
            vehicleId: "TRK-1",
            fromNodeId: "HUB-H",
            fromMinute: 304,
            route: ["E-H-D", "E-D-C"],
          },
        ],
        newShipments: [],
        stockMoves: [],
      },
      arrivals: [],
    });
    expect(through.map((r) => r.code)).toEqual(["road-closed"]);
  });

  it("lets waiting win when the deadline has enough slack", () => {
    // Seven hours of slack: the 6-hour wait is on time, the detour costs 120 km.
    const c = compareOptions(
      "ORD-1",
      WORKED_MINUTE,
      options(workedExample(420)),
    );
    expect(c.recommendedId).toBe("wait:SHP-1");
    expect(c.options.map((o) => [o.strategy, o.totalPaise])).toEqual([
      ["wait", 60_000],
      ["detour", 144_000],
    ]);
  });

  it("starts every plan where the truck can turn: its next node, or where it holds", () => {
    const s = workedExample();
    // On the RJP-B road: from B when it gets there.
    expect(tripStart(s, "SHP-1", 130)).toMatchObject({
      nodeId: "WH-B",
      minute: 147,
      remaining: ["E-B-KNL", "E-KNL-H", "E-H-D", "E-D-C"],
      baselineEta: 500,
      baselineMetres: 245_900,
    });
    // Holding at the hub: from the hub, now.
    expect(tripStart(s, "SHP-1", 310)).toMatchObject({
      nodeId: "HUB-H",
      minute: 310,
      remaining: ["E-H-D", "E-D-C"],
    });
    // Not yet departed: from its origin at its departure.
    expect(tripStart(s, "SHP-2", 100)).toMatchObject({
      nodeId: "WH-B",
      minute: 150,
    });
  });

  it("leaves out sunk costs: distance driven and time already waited", () => {
    const s = workedExample();
    // Priced from A, from B or from KNL, the wait costs the same.
    for (const minute of [0, WORKED_MINUTE, 260]) {
      expect(byStrategy(options(s, minute), "wait")[0]!.totalPaise).toBe(
        310_000,
      );
    }
    // Six minutes into the hold, only the rest of it is charged.
    const [wait] = byStrategy(options(s, 310), "wait");
    expect(amounts(wait!)).toEqual({
      waiting: 59_000, // 354 min at Rs 100 an hour
      "late-penalty": 250_000,
    });
  });

  it("never charges fuel twice, nor the driver when the distance rate covers driving", () => {
    // Worked rates: Rs 12 a km covers fuel and driver, so the detour's extra
    // three hours of driving add nothing beyond its distance.
    const d = byStrategy(options(workedExample()), "detour")[0]!;
    expect(d.costs.filter((l) => l.kind === "distance")).toHaveLength(1);
    expect(d.costs.some((l) => l.kind === "driving")).toBe(false);

    const card = workedRates();
    // A card cannot charge driving time when its distance rate covers the driver...
    expect(
      RateCardSchema.safeParse({ ...card, driving: card.waiting }).success,
    ).toBe(false);
    // ...nor leave fuel out of the distance rate: fuel has no other rate.
    expect(
      RateCardSchema.safeParse({
        ...card,
        distance: { ...card.distance, includes: ["driver"] },
      }).success,
    ).toBe(false);
  });

  it("marks a cost with no figure unknown, and the plan partial", () => {
    const corridor = RateCardSchema.parse(corridorRates);
    expect(corridor.handling.paise).toBeNull();
    const lines = priceQuantities(synthetic(), corridor, {
      ...NO_CHANGE,
      distance: [{ vehicleId: "TRK-2", metres: 20_000 }],
      handledUnits: 100,
    });
    expect(lines.map((l) => [l.kind, l.amountPaise])).toEqual([
      ["distance", 38_144], // 20 km at Rs 95.36 / 5 km
      ["handling", null],
    ]);
    expect(totalOf(lines)).toEqual({ totalPaise: 38_144, partial: true });

    // A road without stretch data makes the toll unknown, never zero.
    const noStretches = priceQuantities(synthetic(), corridor, {
      ...NO_CHANGE,
      toll: null,
    });
    expect(noStretches.map((l) => [l.kind, l.amountPaise])).toEqual([
      ["toll", null],
    ]);

    // A comparison with a partial option says so.
    const s = workedExample();
    const sub = substitution(s, {
      rates: { ...workedRates(), handling: corridor.handling },
    });
    expect(sub.partial).toBe(true);
    expect(sub.totalPaise).toBe(180_700 - 25_000);
    expect(compareOptions("ORD-1", 130, [...options(s), sub]).partial).toBe(
      true,
    );
  });

  it("rounds half away from zero, after any free allowance and up to any cap", () => {
    expect(divRound(5, 2)).toBe(3);
    expect(divRound(-5, 2)).toBe(-3);
    expect(divRound(4, 3)).toBe(1);
    expect(divRound(-1, 3)).toBe(0);
    const perKm = workedRates().distance;
    expect(charge(perKm, 1)).toBe(1); // 1 m at Rs 12/km = 1.2 paise
    expect(charge(perKm, -120_000)).toBe(-144_000); // avoided
    expect(charge({ ...perKm, free: 10_000 }, 30_000)).toBe(24_000);
    expect(charge({ ...perKm, capPaise: 50_000 }, 120_000)).toBe(50_000);
    expect(charge({ ...perKm, paise: null, basis: "unknown" }, 0)).toBe(0);
    expect(charge({ ...perKm, paise: null, basis: "unknown" }, 1)).toBeNull();

    const card = workedRates();
    expect(penalty(card, 50_000, 90)).toBe(75_000);
    expect(
      penalty(
        { ...card, latePenalty: { ...card.latePenalty, graceMinutes: 30 } },
        50_000,
        90,
      ),
    ).toBe(50_000);
    expect(
      penalty(
        { ...card, latePenalty: { ...card.latePenalty, capPaise: 60_000 } },
        50_000,
        300,
      ),
    ).toBe(60_000);
  });

  it("bounds the route search and never passes through another customer's site", () => {
    const s = synthetic();
    const { routes, truncated } = simplePaths(s, "WH-B", "CUST-C", new Set());
    expect(truncated).toBe(false);
    expect(routes.length).toBeGreaterThan(1);
    for (const r of routes) expect(r).not.toContain("E-ZRK-E");
  });
});

describe("tolls by named stretch", () => {
  const card = RateCardSchema.parse(corridorRates);
  const roadStretches = RoadStretchesSchema.parse(stretches);

  it("price each stretch by the first class its name matches", () => {
    const metres = tollMetres(card, roadStretches, [
      "E-GRN-JWR",
      "E-H-KNJ",
      "E-H-D",
    ])!;
    expect(metres.get("yamuna-expressway")).toBe(37_210);
    // E-H-D leaves the hub on 2.8 km of the expressway before NH19.
    expect(metres.get("agra-lucknow-expressway")).toBe(80_268 + 2_847);
    expect(metres.get("national-highway")).toBeGreaterThan(160_000);
    // Every metre of every road lands in exactly one class.
    const total = [...metres.values()].reduce((a, b) => a + b, 0);
    const lengths = ["E-GRN-JWR", "E-H-KNJ", "E-H-D"]
      .flatMap((id) => roadStretches.edges[id]!)
      .reduce((a, p) => a + p.metres, 0);
    expect(total).toBe(lengths);
  });

  it("are unknown for a road with no stretch data", () => {
    expect(tollMetres(card, roadStretches, ["E-NOT-A-ROAD"])).toBeNull();
    expect(tollMetres(card, undefined, ["E-GRN-JWR"])).toBeNull();
  });
});
