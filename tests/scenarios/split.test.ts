import { describe, expect, it } from "vitest";
import {
  RateCardSchema,
  RoadStretchesSchema,
  WarehouseOpsSchema,
  type Disruption,
  type NetworkSnapshot,
} from "../../packages/contracts/src/index";
import {
  advanceTo,
  applyPlan,
  edgesInZone,
  orderRecovery,
  rejectionsFor,
  shipmentOptions,
  summarizeInventory,
  validateNetwork,
  type RecoveryContext,
} from "../../packages/engine/src/index";
import { loadFixture } from "../../apps/api/src/fixtures";
import { splitExample } from "../fixtures/passing";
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
 * Split fulfilment on the worked example (synthetic network, test-only
 * rates and warehouse times), with too little free stock anywhere for one
 * warehouse to replace Truck 1's 100 units. The corridor test asserts only
 * what applies there.
 */

const SPLIT = "split:SHP-1:WH-B:WH-D:WH-A";
const ctx = (): RecoveryContext => ({ rates: workedRates(), ops: workedOps() });
const found = (s: NetworkSnapshot) =>
  shipmentOptions(s, "SHP-1", WORKED_MINUTE, ctx());
const split = (s: NetworkSnapshot) =>
  found(s).options.find((o) => o.id === SPLIT)!;
const units = (s: NetworkSnapshot) =>
  summarizeInventory(s).reduce((n, i) => n + i.total, 0);

describe("splitting an order across two warehouses", () => {
  it("sends 60 + 40 from D and A when neither has 100 free", () => {
    const o = split(splitExample(60, 40));
    expect(o.feasible).toBe(true);
    expect(o.title).toBe(
      "Split the order: Warehouse D 60 + Warehouse A 40 cartons; store the load at Warehouse B",
    );
    expect(o.split!.storage).toMatchObject({
      warehouseId: "WH-B",
      units: 100,
      arriveMinute: 160,
    });
    // D loads 60 units in 36 min; A loads 40 in 24. A's only open road to C
    // is the long way round, so the order arrives with A's share at 834.
    expect(
      o.split!.supplies.map((p) => [
        p.warehouseId,
        p.vehicleId,
        p.units,
        p.departMinute,
        p.arriveMinute,
      ]),
    ).toEqual([
      ["WH-D", "TRK-2", 60, 166, 280],
      ["WH-A", "TRK-5", 40, 154, 834],
    ]);
    expect(o.arrivals[0]).toMatchObject({ eta: 834, minutesLate: 274 });
    expect(o.changes.stockMoves).toEqual([
      {
        warehouseId: "WH-D",
        skuId: "SKU-BLANKET",
        units: 60,
        from: "available",
        to: "reserved",
      },
      {
        warehouseId: "WH-A",
        skuId: "SKU-BLANKET",
        units: 40,
        from: "available",
        to: "reserved",
      },
      {
        warehouseId: "WH-B",
        skuId: "SKU-BLANKET",
        units: 100,
        from: "in-transit",
        to: "stored",
      },
    ]);
    // 10 km + 20 km + 466.1 km at Rs 12; 100 handled, stored a day and
    // loaded; two vehicle trips; 274 min late at Rs 500 an hour.
    expect(o.costs.map((l) => [l.kind, l.quantity, l.amountPaise])).toEqual([
      ["distance", 10_000, 12_000],
      ["distance", 20_000, 24_000],
      ["distance", 466_100, 559_320],
      ["handling", 100, 25_000],
      ["storage", 100, 2_200],
      ["dispatch", 100, 37_500],
      ["vehicle", 2, 160_000],
      ["replenishment", 100, 0],
      ["late-penalty", 274, 228_333],
    ]);
    expect(o.totalPaise).toBe(1_048_353);
  });

  it("rejects 60 + 39 for a 100-unit full order", () => {
    const o = split(splitExample(60, 39));
    expect(o.split!.supplies.map((p) => p.units)).toEqual([60, 39]);
    expect(o.feasible).toBe(false);
    expect(o.rejections).toEqual([
      {
        code: "incomplete",
        message:
          "The plan delivers 99 of the 100 cartons ordered; the order must arrive in full.",
      },
    ]);
  });

  it("tries at most two sources", () => {
    // Three partial sources: D 40, A 30 and B 30 with a free truck.
    const s = splitExample(40, 30);
    s.shipments = s.shipments.filter((x) => x.id !== "SHP-2");
    const b = s.stock.find((r) => r.warehouseId === "WH-B")!;
    b.available = 30;
    b.reserved = 0;
    const splits = found(s).options.filter((o) => o.strategy === "split");
    expect(splits.length).toBeGreaterThan(0);
    for (const o of splits) {
      expect(o.split!.supplies).toHaveLength(2);
      expect(o.feasible).toBe(false);
      expect(o.rejections.map((r) => r.code)).toContain("incomplete");
    }
  });

  it("is not offered when one warehouse can send the whole load", () => {
    const f = found(workedExample());
    expect(f.options.some((o) => o.strategy === "split")).toBe(false);
    expect(f.notOffered).toContainEqual({
      strategy: "split",
      reason: "Warehouse D can send the whole load, so the order is not split.",
    });
  });

  it("never splits an order that must arrive in one delivery", () => {
    const s = splitExample(60, 40);
    s.orders.find((o) => o.id === "ORD-1")!.divisible = false;
    const f = found(s);
    expect(f.options.some((o) => o.strategy === "split")).toBe(false);
    expect(f.notOffered).toContainEqual({
      strategy: "split",
      reason:
        "Customer C's order must arrive in one delivery, so it is not split.",
    });
    // The rule holds for any plan, not only the ones the strategy builds.
    const forced = split(splitExample(60, 40));
    expect(rejectionsFor(s, forced)).toContainEqual({
      code: "not-divisible",
      message:
        "Customer C's order must arrive in one delivery; it cannot be split.",
    });
  });
});

describe("approving a split preserves every delivered quantity", () => {
  it("C receives exactly 60 + 40, B stores the original 100, and no unit is created or lost", () => {
    const s = splitExample(60, 40);
    const applied = applyPlan(s, split(s), workedOps());
    if (!applied.ok) throw new Error(JSON.stringify(applied.rejections));
    expect(validateNetwork(applied.snapshot)).toEqual([]);
    const end = advanceTo(applied.snapshot, 1440).snapshot;
    const toC = end.shipments.filter(
      (x) => x.orderId === "ORD-1" && x.status === "delivered",
    );
    expect(toC.map((x) => [x.originId, x.quantity])).toEqual([
      ["WH-D", 60],
      ["WH-A", 40],
    ]);
    const stock = (id: string) => {
      const r = end.stock.find((x) => x.warehouseId === id)!;
      return [r.available, r.reserved, r.stored];
    };
    expect(stock("WH-D")).toEqual([0, 0, 0]);
    expect(stock("WH-A")).toEqual([0, 0, 0]);
    expect(stock("WH-B")).toEqual([300, 0, 100]);
    // Jaipur's 60 are delivered exactly as without the plan.
    const jaipur = (x: NetworkSnapshot) =>
      x.shipments
        .filter((sh) => sh.orderId === "ORD-2" && sh.status === "delivered")
        .map((sh) => [sh.quantity, sh.deliveredMinute]);
    expect(jaipur(end)).toEqual(jaipur(advanceTo(s, 1440).snapshot));
    for (let m = WORKED_MINUTE; m <= 1440; m += 10) {
      expect(units(advanceTo(applied.snapshot, m).snapshot)).toBe(units(s));
    }
  });

  it("counts units already delivered when it checks the order is complete", () => {
    // ORD-1 is for 140: 40 were delivered earlier; Truck 1 carries the rest.
    const s = splitExample(60, 40);
    s.orders.find((o) => o.id === "ORD-1")!.quantity = 140;
    s.shipments.push({
      id: "SHP-9",
      orderId: "ORD-1",
      skuId: "SKU-BLANKET",
      quantity: 40,
      originId: "WH-D",
      destinationId: "CUST-C",
      vehicleId: "TRK-2",
      status: "delivered",
      route: ["E-D-C"],
      departMinute: 0,
      deliveredMinute: 114,
    });
    expect(validateNetwork(s)).toEqual([]);
    expect(split(s).feasible).toBe(true);
    const short = split(splitExample(60, 39));
    expect(rejectionsFor(s, short)).toContainEqual({
      code: "incomplete",
      message:
        "The plan delivers 139 of the 140 cartons ordered; the order must arrive in full.",
    });
  });
});

describe("on the demo corridor", () => {
  const corridor: RecoveryContext = {
    rates: RateCardSchema.parse(rates),
    stretches: RoadStretchesSchema.parse(stretches),
    ops: WarehouseOpsSchema.parse(warehouseOps),
  };
  const agraEtawah = (s: NetworkSnapshot): Disruption => {
    const zone = s.fogZones.find((z) => z.id === "FOG-AGE")!;
    return {
      id: "00000000-0000-4000-8000-0000000000a9",
      kind: "fog",
      zoneId: zone.id,
      edgeIds: edgesInZone(s, zone),
      injectedMinute: 40,
      startMinute: 40,
      endMinute: 400,
      effect: { type: "closure" },
      requestDigest: "0".repeat(64),
    };
  };

  it("does not split when Kanpur can send the whole load", () => {
    const s = structuredClone(loadFixture("winter-corridor")!.snapshot);
    s.disruptions = [agraEtawah(s)];
    const c = orderRecovery(advanceTo(s, 40).snapshot, "ORD-1", 40, corridor)!;
    expect(c.options.some((o) => o.strategy === "split")).toBe(false);
    expect(c.notOffered).toContainEqual({
      strategy: "split",
      reason: "Delhi DC can send the whole load, so the order is not split.",
    });
  });

  it("says plainly it cannot split once another order takes Kanpur's stock", () => {
    const s = structuredClone(loadFixture("winter-corridor")!.snapshot);
    s.disruptions = [agraEtawah(s)];
    const kanpur = s.stock.find((r) => r.warehouseId === "WH-D")!;
    kanpur.available = 40;
    kanpur.reserved = 110;
    // Without Delhi DC's spare truck, only Kanpur could send anything.
    s.vehicles = s.vehicles.filter((v) => v.id !== "TRK-4");
    const c = orderRecovery(advanceTo(s, 40).snapshot, "ORD-1", 40, corridor)!;
    expect(c.options.some((o) => o.strategy === "split")).toBe(false);
    expect(c.notOffered).toContainEqual({
      strategy: "split",
      reason:
        "Only Kanpur DC has both free stock and a free truck, so the order cannot be split across two warehouses.",
    });
  });
});
