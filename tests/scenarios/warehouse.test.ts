import { describe, expect, it } from "vitest";
import {
  RateCardSchema,
  RoadStretchesSchema,
  WarehouseOpsSchema,
  type Disruption,
  type NetworkSnapshot,
  type RecoveryOption,
} from "../../packages/contracts/src/index";
import {
  advanceTo,
  applyPlan,
  edgesInZone,
  orderImpacts,
  orderRecovery,
  previewPlan,
  rejectionsFor,
  routeTimeline,
  shipmentOptions,
  storageRejections,
  substituteDraft,
  substitutePlans,
  summarizeInventory,
  tripStart,
  vehiclePositions,
  type RecoveryContext,
} from "../../packages/engine/src/index";
import { loadFixture } from "../../apps/api/src/fixtures";
import {
  WORKED_MINUTE,
  workedExample,
  workedOps,
  workedRates,
} from "../fixtures/workedExample";
import rates from "../../data/rates.json";
import stretches from "../../data/road-stretches.json";
import warehouseOps from "../../data/scenarios/warehouse.json";

/**
 * Warehouse substitution: store a delayed truck's load at a warehouse it can
 * reach and supply the customer from another warehouse's free stock. The
 * mechanics are checked on the worked example (synthetic network, test-only
 * rates); the corridor tests assert relationships, not rupees.
 */

const SUBSTITUTE = "substitute:SHP-1:WH-B:WH-D";
const DETOUR = "detour:SHP-1:E-BX-B.E-B-YNR.E-YNR-SML.E-SML-C";

const ctx = (
  replenishment = 0,
): RecoveryContext & {
  ops: ReturnType<typeof workedOps>;
} => ({ rates: workedRates(replenishment), ops: workedOps() });

const optionsAt = (s: NetworkSnapshot, c = ctx()) =>
  shipmentOptions(s, "SHP-1", WORKED_MINUTE, c).options;
const substitute = (s: NetworkSnapshot, c = ctx()) =>
  optionsAt(s, c).find((o) => o.id === SUBSTITUTE)!;
const start = (s: NetworkSnapshot) => tripStart(s, "SHP-1", WORKED_MINUTE)!;
/** One store-and-supply pair, priced as the strategy would. */
const pair = (s: NetworkSnapshot, storageId: string, supplierId: string) => {
  const d = substituteDraft(
    s,
    start(s),
    WORKED_MINUTE,
    { storageId, supplierId },
    ctx(),
  )!;
  const rejections = [
    ...(d.rejections ?? []),
    ...rejectionsFor(s, d, ctx().ops),
  ];
  return { draft: d, rejections };
};
const stockAt = (s: NetworkSnapshot, warehouseId: string) => {
  const r = s.stock.find((x) => x.warehouseId === warehouseId)!;
  return { available: r.available, reserved: r.reserved, stored: r.stored };
};
const units = (s: NetworkSnapshot) =>
  summarizeInventory(s).reduce((n, i) => n + i.total, 0);

describe("the worked example, end to end", () => {
  it("stores at B and supplies C from D for Rs 1,807, from the strategy's own quantities", () => {
    const sub = substitute(workedExample());
    expect(sub.title).toBe(
      "Store the load at Warehouse B; Warehouse D supplies Customer C",
    );
    expect(sub.costs.map((l) => [l.label, l.quantity, l.amountPaise])).toEqual([
      ["Extra distance, Truck 1", 10_000, 12_000], // the 10 km spur to B
      ["Extra distance, Truck 2", 20_000, 24_000], // D to C
      ["Handling at B", 100, 25_000],
      ["Storage at B", 100, 2_200], // 100 units for 1 day
      ["Dispatch handling at D", 100, 37_500],
      ["Vehicle base charge", 1, 80_000],
      ["Replenishment", 100, 0],
    ]);
    expect(sub.totalPaise).toBe(180_700);
    expect(sub.feasible).toBe(true);
    expect(sub.partial).toBe(false);
    // Loading starts at the decision minute: 1 h, then 114 min to C.
    expect(sub.substitution).toEqual({
      storage: {
        warehouseId: "WH-B",
        shipmentId: "SHP-1",
        vehicleId: "TRK-1",
        units: 100,
        arriveMinute: 160,
        unloadStartMinute: 160,
        unloadMinutes: 60,
        storedDays: 1,
        disposition: "The warehouse keeps the units for its own orders.",
      },
      supply: {
        warehouseId: "WH-D",
        vehicleId: "TRK-2",
        units: 100,
        loadStartMinute: 130,
        loadMinutes: 60,
        departMinute: 190,
        arriveMinute: 304,
        route: ["E-D-C"],
      },
    });
    expect(sub.arrivals).toEqual([
      {
        orderId: "ORD-1",
        plannedEta: 500,
        eta: 304,
        minutesLate: 0,
        plannedMinutesLate: 0,
      },
    ]);
  });

  it("recommends D supplying C, saving Rs 1,293 against waiting and Rs 633 against the detour", () => {
    const c = orderRecovery(workedExample(), "ORD-1", WORKED_MINUTE, ctx())!;
    expect(c.recommendedId).toBe(SUBSTITUTE);
    expect(c.partial).toBe(false);
    expect(c.savings).toEqual([
      { optionId: DETOUR, paise: 63_300, partial: false },
      { optionId: "wait:SHP-1", paise: 129_300, partial: false },
    ]);
    // A and B have no free truck, so their substitutions are ruled out, with reasons.
    const rejected = c.options.filter((o) => !o.feasible);
    expect(rejected.map((o) => [o.id, o.rejections[0]!.code])).toEqual([
      ["substitute:SHP-1:WH-A:WH-B", "no-vehicle"],
      ["substitute:SHP-1:WH-B:WH-A", "no-vehicle"],
    ]);
  });

  it("with Rs 700 of replenishment the substitution costs Rs 2,507 and the detour wins by Rs 67", () => {
    const c = orderRecovery(workedExample(), "ORD-1", WORKED_MINUTE, ctx(700))!;
    expect(c.options.find((o) => o.id === SUBSTITUTE)!.totalPaise).toBe(
      250_700,
    );
    expect(c.recommendedId).toBe(DETOUR);
    expect(c.savings[0]).toEqual({
      optionId: SUBSTITUTE,
      paise: 6_700,
      partial: false,
    });
  });

  it("rejects the substitution entirely when D loses its available stock", () => {
    const s = workedExample();
    s.stock.find((r) => r.warehouseId === "WH-D")!.available = 0;
    const c = orderRecovery(s, "ORD-1", WORKED_MINUTE, ctx())!;
    expect(c.options.filter((o) => o.feasible).map((o) => o.strategy)).toEqual([
      "detour",
      "wait",
    ]);
    expect(c.recommendedId).toBe(DETOUR);
    expect(c.options.find((o) => o.id === SUBSTITUTE)!.rejections).toEqual([
      {
        code: "stock-short",
        message: "Warehouse D has 0 cartons available; the plan needs 100.",
      },
    ]);
  });
});

describe("approving a substitution (the pure apply that approval will commit)", () => {
  it("in a 100-unit test, C receives exactly 100, D issues 100 and B receives the original 100 on arrival", () => {
    const s = workedExample();
    const sub = substitute(s);
    const applied = applyPlan(s, sub, workedOps());
    if (!applied.ok) throw new Error(JSON.stringify(applied.rejections));
    const a = applied.snapshot;
    expect(applied.shipmentIds).toEqual(["SHP-1", "SHP-3"]);

    // The original shipment now ends at B and no longer serves C.
    const original = a.shipments.find((x) => x.id === "SHP-1")!;
    expect(original).toMatchObject({
      destinationId: "WH-B",
      divertedFromOrderId: "ORD-1",
      receiveAs: "stored",
      route: ["E-A-RJP", "E-RJP-BX", "E-BX-B"],
      notBefore: [{ edgeIndex: 2, minute: 147 }],
    });
    expect(original.orderId).toBeUndefined();
    // D reserves 100 for a new planned shipment to C.
    expect(stockAt(a, "WH-D")).toEqual({
      available: 50,
      reserved: 100,
      stored: 0,
    });
    expect(a.shipments.find((x) => x.id === "SHP-3")).toEqual({
      id: "SHP-3",
      orderId: "ORD-1",
      skuId: "SKU-BLANKET",
      quantity: 100,
      originId: "WH-D",
      destinationId: "CUST-C",
      vehicleId: "TRK-2",
      route: ["E-D-C"],
      departMinute: 190,
      status: "planned",
    });

    // Travel already done is unchanged: Truck 1 is where it was.
    for (const m of [60, 130, 146]) {
      expect(vehiclePositions(a, m).get("TRK-1")!.lngLat).toEqual(
        vehiclePositions(s, m).get("TRK-1")!.lngLat,
      );
    }

    // B receives the original 100 into storage when Truck 1 arrives at 160.
    expect(stockAt(advanceTo(a, 159).snapshot, "WH-B").stored).toBe(0);
    const at160 = advanceTo(a, 160);
    // (Jaipur's reserved 60 left on Truck 3 at 150.)
    expect(stockAt(at160.snapshot, "WH-B")).toEqual({
      available: 300,
      reserved: 0,
      stored: 100,
    });
    expect(at160.events).toContainEqual({
      kind: "arrived",
      minute: 160,
      shipmentId: "SHP-1",
      vehicleId: "TRK-1",
      locationId: "WH-B",
    });

    // D issues 100 on departure, and C receives exactly 100, on time.
    const end = advanceTo(a, 1440).snapshot;
    expect(stockAt(end, "WH-D")).toEqual({
      available: 50,
      reserved: 0,
      stored: 0,
    });
    const toC = end.shipments.filter(
      (x) => x.destinationId === "CUST-C" && x.status === "delivered",
    );
    expect(toC.map((x) => [x.id, x.quantity, x.deliveredMinute])).toEqual([
      ["SHP-3", 100, 304],
    ]);
    expect(orderImpacts(end).find((i) => i.orderId === "ORD-1")).toMatchObject({
      delivered: true,
      status: "on-time",
      revisedEta: 304,
    });
    // Units are moved, never created or lost.
    expect(units(a)).toBe(units(s));
    expect(units(end)).toBe(units(s));
  });

  it("previewing the plan changes no stock, and shows every movement", () => {
    const s = workedExample();
    const sub = substitute(s);
    const before = structuredClone(s);
    const result = previewPlan(s, sub, WORKED_MINUTE, workedOps());
    expect(s).toEqual(before);
    // Applying is pure too: the input snapshot is never touched.
    applyPlan(s, sub, workedOps());
    expect(s).toEqual(before);

    if (!result.ok) throw new Error("preview failed");
    const p = result.preview;
    expect(p.totalUnits).toEqual({ before: 810, after: 810 });
    expect(p.stock.map((r) => [r.warehouseId, r.now, r.with])).toEqual([
      [
        "WH-A",
        { available: 200, reserved: 0, stored: 0 },
        { available: 200, reserved: 0, stored: 0 },
      ],
      [
        "WH-B",
        { available: 300, reserved: 60, stored: 0 },
        // Jaipur's 60 leave on Truck 3 either way; the diverted 100 are stored.
        { available: 300, reserved: 0, stored: 100 },
      ],
      [
        "WH-D",
        { available: 150, reserved: 0, stored: 0 },
        { available: 50, reserved: 0, stored: 0 },
      ],
    ]);
    expect(p.stock.find((r) => r.warehouseId === "WH-B")!.without).toEqual({
      available: 300,
      reserved: 0,
      stored: 0,
    });
    expect(p.deliveries).toEqual([
      {
        shipmentId: "SHP-1",
        destinationId: "WH-B",
        units: 100,
        minute: 160,
        receiveAs: "stored",
      },
      {
        shipmentId: "SHP-3",
        orderId: "ORD-1",
        destinationId: "CUST-C",
        units: 100,
        minute: 304,
        receiveAs: "customer",
      },
    ]);
  });

  it("refuses a plan that no longer holds: another order took D's stock", () => {
    const s = workedExample();
    const sub = substitute(s);
    s.stock.find((r) => r.warehouseId === "WH-D")!.available = 40;
    s.stock.find((r) => r.warehouseId === "WH-D")!.reserved = 110;
    const before = structuredClone(s);
    const result = applyPlan(s, sub, workedOps());
    expect(result).toEqual({
      ok: false,
      rejections: [
        {
          code: "stock-short",
          message:
            "Warehouse D has 40 cartons available (110 reserved for other orders); the plan needs 100.",
        },
      ],
    });
    expect(s).toEqual(before);
  });

  it("refuses a plan whose start no longer matches where the truck is", () => {
    const s = workedExample();
    const sub = substitute(s);
    const moved: RecoveryOption = {
      ...sub,
      changes: {
        ...sub.changes,
        reroutes: [{ ...sub.changes.reroutes[0]!, fromMinute: 200 }],
      },
    };
    const result = applyPlan(s, moved, workedOps());
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.rejections[0]!.code).toBe("invalid");
  });

  it("holds a rerouted truck at its start until the plan's minute", () => {
    const s = workedExample();
    const x = s.shipments.find((sh) => sh.id === "SHP-1")!;
    x.notBefore = [{ edgeIndex: 2, minute: 200 }];
    const t = routeTimeline(s, x);
    expect(t.holds[0]).toMatchObject({
      nodeId: "J-BX",
      startMinute: 147,
      endMinute: 200,
      disruptionId: null,
    });
    expect(vehiclePositions(s, 180).get("TRK-1")!.hold?.nodeId).toBe("J-BX");
  });
});

describe("what rules a substitution out", () => {
  it("a full B", () => {
    const s = workedExample();
    s.warehouses.find((w) => w.locationId === "WH-B")!.capacityUnits = 400;
    expect(pair(s, "WH-B", "WH-D").rejections).toEqual([
      {
        code: "capacity",
        message: "Warehouse B has room for 40 more cartons; the load is 100.",
      },
    ]);
    // The strategy then stores at the next warehouse that can take the load.
    const d = substitutePlans(s, start(s), WORKED_MINUTE, ctx()).find(
      (x) => x.substitution!.supply.warehouseId === "WH-D",
    )!;
    expect(d.substitution!.storage.warehouseId).toBe("WH-A");
  });

  it("a mismatched SKU at D", () => {
    const s = workedExample();
    s.skus.push({
      id: "SKU-HEATER",
      name: "Room heaters",
      unitWeightGrams: 5000,
      unitVolumeLitres: 40,
      storageClass: "ambient",
      interchangeable: true,
    });
    s.stock.find((r) => r.warehouseId === "WH-D")!.skuId = "SKU-HEATER";
    expect(pair(s, "WH-B", "WH-D").rejections).toEqual([
      {
        code: "sku-mismatch",
        message: "Warehouse D does not stock thermal blankets, carton of 10.",
      },
    ]);
  });

  it("reserved D stock: reserved units are never taken", () => {
    const s = workedExample();
    Object.assign(
      s.stock.find((r) => r.warehouseId === "WH-D")!,
      {
        available: 0,
        reserved: 150,
      },
    );
    expect(pair(s, "WH-B", "WH-D").rejections).toEqual([
      {
        code: "stock-short",
        message:
          "Warehouse D has 0 cartons available (150 reserved for other orders); the plan needs 100.",
      },
    ]);
    // Every substitution takes free (available) units only.
    for (const o of optionsAt(workedExample()).filter(
      (o) => o.strategy === "substitute",
    )) {
      for (const m of o.changes.stockMoves) {
        expect(m.from === "available" || m.from === "in-transit").toBe(true);
      }
    }
  });

  it("a D route crossing the closure", () => {
    const s = workedExample();
    s.disruptions.push({
      ...s.disruptions[0]!,
      id: "00000000-0000-4000-8000-0000000000dc",
      edgeIds: ["E-D-C"],
      startMinute: 200,
      endMinute: 400,
    });
    expect(pair(s, "WH-B", "WH-D").rejections).toEqual([
      {
        code: "road-closed",
        message: "Uses Road D-C, which fog has closed.",
        untilMinute: 400,
      },
    ]);
  });

  it("no permission to substitute, units that are not interchangeable, no free truck, or B closed for receiving", () => {
    const codes = (change: (s: NetworkSnapshot) => void) => {
      const s = workedExample();
      change(s);
      return pair(s, "WH-B", "WH-D").rejections.map((r) => r.message);
    };
    expect(
      codes((s) => {
        s.warehouses.find((w) => w.locationId === "WH-D")!.allowsSubstitution =
          false;
      }),
    ).toEqual(["Warehouse D may not fulfil other sites' orders."]);
    expect(
      codes((s) => {
        s.skus[0]!.interchangeable = false;
      }),
    ).toEqual([
      "The order needs the exact cartons it was sent; thermal blankets, carton of 10 cannot come from another warehouse.",
    ]);
    expect(
      codes((s) => {
        s.vehicles.find((v) => v.id === "TRK-2")!.locationId = "WH-A";
      }),
    ).toEqual(["Warehouse D has no free truck that can carry the load."]);
    // Truck 1 reaches B at 160 and needs an hour to unload.
    expect(
      codes((s) => {
        s.warehouses.find(
          (w) => w.locationId === "WH-B",
        )!.receivingCloseMinute = 200;
      }),
    ).toEqual([
      "Warehouse B stops receiving for the day before the load could be unloaded.",
    ]);
  });

  it("a warehouse that cannot hold the storage class", () => {
    const s = workedExample();
    s.skus[0]!.storageClass = "chilled";
    expect(
      storageRejections(
        s,
        workedOps(),
        { warehouseId: "WH-B", skuId: "SKU-BLANKET", units: 100 },
        160,
      ),
    ).toEqual([
      {
        code: "storage-class",
        message: "Warehouse B cannot hold chilled goods.",
      },
    ]);
  });

  it("is not offered without warehouse operations, or for a load that has not left", () => {
    const s = workedExample();
    expect(
      shipmentOptions(s, "SHP-1", WORKED_MINUTE, {
        rates: workedRates(),
      }).options.map((o) => o.strategy),
    ).toEqual(["wait", "detour"]);
    // Truck 3 has not left B: its load is simply not sent, not diverted.
    expect(substitutePlans(s, tripStart(s, "SHP-2", 100)!, 100, ctx())).toEqual(
      [],
    );
  });
});

describe("on the demo corridor", () => {
  const corridorCtx: RecoveryContext = {
    rates: RateCardSchema.parse(rates),
    stretches: RoadStretchesSchema.parse(stretches),
    ops: WarehouseOpsSchema.parse(warehouseOps),
  };
  const closure = (s: NetworkSnapshot, zoneId: string): Disruption => ({
    id: "00000000-0000-4000-8000-0000000000a9",
    kind: "fog",
    zoneId,
    edgeIds: edgesInZone(
      s,
      s.fogZones.find((z) => z.id === zoneId)!,
    ),
    injectedMinute: 30,
    startMinute: 30,
    endMinute: 390,
    effect: { type: "closure" },
    requestDigest: "0".repeat(64),
  });

  it("labels every warehouse figure an assumption with its reasoning", () => {
    const ops = WarehouseOpsSchema.parse(warehouseOps);
    for (const f of [
      ops.unloadSecondsPerUnit,
      ops.loadSecondsPerUnit,
      ops.storageDays,
    ]) {
      expect(f.basis).toBe("assumption");
      expect(f.note.length).toBeGreaterThan(20);
    }
  });

  it("with Agra–Etawah closed, stores the load at Agra and supplies the hospital from Kanpur, on time and fully priced", () => {
    const s = structuredClone(loadFixture("winter-corridor")!.snapshot);
    s.disruptions = [closure(s, "FOG-AGE")];
    const now = advanceTo(s, 30).snapshot;
    const c = orderRecovery(now, "ORD-1", 30, corridorCtx)!;
    const subs = c.options.filter((o) => o.strategy === "substitute");
    const feasible = subs.filter((o) => o.feasible);
    // Kanpur, on time; and Delhi DC with its spare truck, on other roads and late.
    expect(feasible.map((o) => o.id)).toEqual([
      "substitute:SHP-1:WH-B:WH-D",
      "substitute:SHP-1:WH-B:WH-A",
    ]);
    expect(feasible[1]!.arrivals[0]!.minutesLate).toBeGreaterThan(0);
    const sub = feasible[0]!;
    // Agra is on Truck 1's route, so the diversion adds no distance for it.
    expect(sub.costs.some((l) => l.label.endsWith("Truck 1"))).toBe(false);
    expect(sub.arrivals[0]!.minutesLate).toBe(0);
    const wait = c.options.find((o) => o.strategy === "wait")!;
    expect(wait.arrivals[0]!.minutesLate).toBeGreaterThan(0);
    // Every cost is priced: handling, storage, dispatch, the extra vehicle
    // and restocking Kanpur as labelled assumptions.
    expect(sub.partial).toBe(false);
    expect(c.partial).toBe(false);
    expect(
      sub.costs
        .filter((l) =>
          [
            "handling",
            "storage",
            "dispatch",
            "vehicle",
            "replenishment",
          ].includes(l.kind),
        )
        .map((l) => [l.kind, l.amountPaise]),
    ).toEqual([
      ["handling", 80_000],
      ["storage", 10_000],
      ["dispatch", 120_000],
      ["vehicle", 1_200_000],
      ["replenishment", 600_000],
    ]);
    // Agra has no free truck; Jaipur's reserved 60 are never used.
    for (const o of subs.filter((x) => !x.feasible)) {
      expect(o.rejections.map((r) => r.code)).toContain("no-vehicle");
    }
    for (const o of subs) {
      expect(
        o.changes.stockMoves.some(
          (m) => m.warehouseId === "WH-B" && m.from === "reserved",
        ),
      ).toBe(false);
    }

    const before = structuredClone(now);
    const p = previewPlan(now, sub, 30, corridorCtx.ops);
    expect(now).toEqual(before);
    if (!p.ok) throw new Error("preview failed");
    expect(p.preview.totalUnits).toEqual({ before: 810, after: 810 });
    const kanpur = p.preview.stock.find((r) => r.warehouseId === "WH-D")!;
    expect(kanpur.with.available).toBe(kanpur.now.available - 100);
    const agra = p.preview.stock.find((r) => r.warehouseId === "WH-B")!;
    expect(agra.with.stored).toBe(agra.now.stored + 100);
    expect(
      p.preview.deliveries.find((d) => d.destinationId === "CUST-C")!.units,
    ).toBe(100);
  });

  it("an Agra supply would cross the closure and Agra has no free truck", () => {
    const s = structuredClone(loadFixture("winter-corridor")!.snapshot);
    s.disruptions = [closure(s, "FOG-AGE")];
    const now = advanceTo(s, 130).snapshot;
    // Truck 3 has left for Jaipur by 130, so Agra has no truck to send.
    const c = orderRecovery(now, "ORD-1", 130, corridorCtx)!;
    const fromAgra = c.options.find(
      (o) => o.strategy === "substitute" && o.id.endsWith(":WH-B"),
    )!;
    expect(fromAgra.feasible).toBe(false);
    expect(fromAgra.rejections.map((r) => r.code)).toContain("no-vehicle");
  });
});
