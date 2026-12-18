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
  summarizeInventory,
  validateNetwork,
  vehiclePositions,
  type RecoveryContext,
} from "../../packages/engine/src/index";
import { loadFixture } from "../../apps/api/src/fixtures";
import {
  FOG_ID,
  PASSING_MINUTE,
  passingAt,
  passingOps,
  passingTruck,
  type PassingOptions,
} from "../fixtures/passing";
import { workedRates } from "../fixtures/workedExample";
import rates from "../../data/rates.json";
import stretches from "../../data/road-stretches.json";
import warehouseOps from "../../data/scenarios/warehouse.json";

/**
 * Passing-truck pickup on a small fixture built from the synthetic network
 * (tests/fixtures/passing.ts), with the worked example's test-only rates, so
 * every minute and rupee can be checked by hand. The corridor test asserts
 * only what applies there.
 */

const PICKUP = "pickup:SHP-1:HUB-H:SHP-3";
const ctx = (): RecoveryContext => ({
  rates: workedRates(),
  ops: passingOps(),
});
const options = (s: NetworkSnapshot, minute = PASSING_MINUTE) =>
  shipmentOptions(s, "SHP-1", minute, ctx());
const pickup = (opts: PassingOptions = {}, minute = PASSING_MINUTE) =>
  options(passingAt(minute, opts), minute).options.find(
    (o) => o.id === PICKUP,
  )!;
const lines = (o: RecoveryOption) =>
  o.costs.map((l) => [l.kind, l.quantity, l.amountPaise]);
const units = (s: NetworkSnapshot) =>
  summarizeInventory(s).reduce((n, i) => n + i.total, 0);

describe("a passing truck takes an extra stop", () => {
  it("a 20-minute insertion with 30 minutes of slack succeeds", () => {
    const p = pickup({ slackMinutes: 30 });
    expect(p.feasible).toBe(true);
    expect(p.title).toBe(
      "Truck 4 collects the load at Hub H and drops it at Customer C on its way to Customer F",
    );
    // Truck 1 reaches H at 304; Truck 4 at 357, so it does not wait.
    expect(p.pickup).toMatchObject({
      hubId: "HUB-H",
      cargo: { vehicleId: "TRK-1", units: 100, arriveMinute: 304 },
      carrier: {
        vehicleId: "TRK-4",
        orderId: "ORD-3",
        destinationId: "CUST-F",
        arriveHubMinute: 357,
        plannedArriveMinute: 507,
        arriveMinute: 527,
      },
      transfer: {
        startMinute: 357,
        unloadMinutes: 5,
        loadMinutes: 5,
        endMinute: 367,
      },
      deliverMinute: 502,
    });
    // 10 minutes at the hub and 10 minutes more driving: 20 minutes.
    const c = p.pickup!.carrier;
    expect(c.arriveMinute - c.plannedArriveMinute).toBe(20);
    expect(p.arrivals).toEqual([
      {
        orderId: "ORD-1",
        plannedEta: 500,
        eta: 502,
        minutesLate: 0,
        plannedMinutesLate: 0,
      },
      {
        orderId: "ORD-3",
        plannedEta: 507,
        eta: 527,
        minutesLate: 0,
        plannedMinutesLate: 0,
      },
    ]);
    expect(p.approvals).toEqual([]);
    // 10 km x Rs 12 + 10 min x Rs 100/h + 100 x Rs 2.50 + 100 x Rs 3.75.
    expect(lines(p)).toEqual([
      ["distance", 10_000, 12_000],
      ["waiting", 10, 1_667],
      ["handling", 100, 25_000],
      ["dispatch", 100, 37_500],
    ]);
    expect(p.totalPaise).toBe(76_167);
    expect(p.partial).toBe(false);
  });

  it("with 10 minutes of slack, a hard deadline blocks it", () => {
    const p = pickup({ slackMinutes: 10, deadlineType: "hard" });
    expect(p.feasible).toBe(false);
    expect(p.rejections).toEqual([
      {
        code: "deadline",
        message:
          "Customer F's order has a hard deadline; this plan would make it 10 min late.",
      },
    ]);
  });

  it("a soft deadline requires explicit approval and includes the penalty", () => {
    const p = pickup({ slackMinutes: 10, deadlineType: "soft" });
    expect(p.feasible).toBe(true);
    expect(p.approvals).toEqual([
      expect.objectContaining({
        code: "soft-deadline",
        orderId: "ORD-3",
        minutesLate: 10,
        addedMinutes: 10,
        // 10 minutes at Rs 300 an hour.
        penaltyPaise: 5_000,
      }),
    ]);
    expect(lines(p)).toContainEqual(["late-penalty", 10, 5_000]);
    expect(p.totalPaise).toBe(76_167 + 5_000);
  });

  it("loads the picked-up units last and checks the load on every leg", () => {
    const p = pickup();
    // On to H with its own 50; H to C with 150; C to F with 50 again.
    expect(p.pickup!.legs).toEqual([
      {
        fromId: "J-KNL",
        toId: "HUB-H",
        units: 50,
        grams: 600_000,
        litres: 3_000,
      },
      {
        fromId: "HUB-H",
        toId: "CUST-C",
        units: 150,
        grams: 1_800_000,
        litres: 9_000,
      },
      {
        fromId: "CUST-C",
        toId: "CUST-F",
        units: 50,
        grams: 600_000,
        litres: 3_000,
      },
    ]);
    // C comes before F on the new route.
    const route = p.changes.reroutes.find(
      (r) => r.shipmentId === "SHP-3",
    )!.route;
    expect(route).toEqual(["E-KNL-H", "E-H-PX", "E-PX-C", "E-C-F"]);
    // A 2-tonne truck takes 50 + 100 units (1,800 kg), not 100 + 100.
    expect(pickup({ capacityGrams: 2_000_000 }).feasible).toBe(true);
    const full = pickup({ capacityGrams: 2_000_000, ownUnits: 100 });
    expect(full.feasible).toBe(false);
    expect(full.rejections).toEqual([
      {
        code: "capacity",
        message:
          "Truck 4 would carry 2400 kg and 12000 litres from Hub H to Customer C; it takes 2000 kg and 30000 litres.",
      },
    ]);
  });

  it("waits at the hub for a load that arrives later, and counts the wait", () => {
    // Truck 4 leaves B at 100 and reaches H at 257, before Truck 1 (304).
    const p = pickup({ carrierDepart: 100, slackMinutes: 80 });
    expect(p.pickup!.carrier.arriveHubMinute).toBe(257);
    expect(p.pickup!.transfer).toEqual({
      startMinute: 304,
      unloadMinutes: 5,
      loadMinutes: 5,
      endMinute: 314,
    });
    expect(p.warnings).toEqual(["Truck 4 waits 47 min at Hub H for Truck 1."]);
    expect(p.waitingMinutes).toBe(57);
    expect(p.pickup!.deliverMinute).toBe(449);
    expect(p.feasible).toBe(true);
  });

  it("a truck stranded inside the same closure cannot hand over its cargo", () => {
    // Fog closes B–KNL at 220 while both trucks are on it.
    const s = passingTruck();
    s.disruptions.push({
      ...s.disruptions[0]!,
      id: "00000000-0000-4000-8000-0000000000f1",
      edgeIds: ["E-B-KNL"],
      injectedMinute: 220,
      startMinute: 220,
      endMinute: 700,
    });
    const now = advanceTo(s, 230).snapshot;
    const p = options(now, 230).options.find((o) => o.id === PICKUP)!;
    expect(p.feasible).toBe(false);
    expect(p.rejections.filter((r) => r.code === "stranded")).toEqual([
      {
        code: "stranded",
        message:
          "Truck 1 is stuck on Road B-KNL, which fog has closed; it cannot bring the load to Hub H before the road reopens.",
        untilMinute: 700,
      },
      {
        code: "stranded",
        message:
          "Truck 4 is stuck on Road B-KNL, which fog has closed; it cannot reach Hub H to collect the load before the road reopens.",
        untilMinute: 700,
      },
    ]);
  });

  it("moves the same units, so unique goods may be picked up but never substituted or split", () => {
    const s = passingAt();
    s.skus[0]!.interchangeable = false;
    const found = options(s);
    expect(found.options.find((o) => o.id === PICKUP)!.feasible).toBe(true);
    const subs = found.options.filter((x) => x.strategy === "substitute");
    expect(subs.every((o) => !o.feasible)).toBe(true);
    // Warehouse D has a free truck and stock, but not the same units.
    expect(
      subs.find((o) => o.id.endsWith(":WH-D"))!.rejections.map((r) => r.code),
    ).toContain("not-substitutable");
    expect(found.notOffered).toContainEqual({
      strategy: "split",
      reason:
        "The order needs the exact cartons it was sent, so no other warehouse can supply part of it.",
    });
  });

  it("only hands over at a hub, and only to a truck whose trip stops there for the load", () => {
    const s = passingAt();
    const p = pickup();
    // The same handover moved to a junction.
    const atJunction = structuredClone(p);
    atJunction.changes.newShipments[0]!.originId = "J-KNL";
    expect(rejectionsFor(s, atJunction).map((r) => r.code)).toContain(
      "no-handover",
    );
    // Truck 4's trip no longer stops at the hub.
    const noStop = structuredClone(p);
    delete noStop.changes.reroutes[1]!.handover;
    expect(rejectionsFor(s, noStop).map((r) => r.message)).toContain(
      "Truck 4's trip does not stop at Hub H for the load.",
    );
  });
});

describe("approving a pickup (the pure apply that approval will commit)", () => {
  it("hands the load over at the hub and preserves every delivered quantity", () => {
    const s = passingAt();
    const p = pickup();
    const applied = applyPlan(s, p, passingOps());
    if (!applied.ok) throw new Error(JSON.stringify(applied.rejections));
    const a = applied.snapshot;
    expect(validateNetwork(a)).toEqual([]);
    expect(applied.shipmentIds).toEqual(["SHP-1", "SHP-3", "SHP-4"]);

    // Truck 1's trip now ends at the hub; it no longer serves ORD-1.
    const original = a.shipments.find((x) => x.id === "SHP-1")!;
    expect(original).toMatchObject({
      destinationId: "HUB-H",
      divertedFromOrderId: "ORD-1",
      route: ["E-A-RJP", "E-RJP-B", "E-B-KNL", "E-KNL-H"],
    });
    expect(original.orderId).toBeUndefined();
    expect(original.receiveAs).toBeUndefined();
    // Truck 4 holds at the hub for the handover, then goes C first, then F.
    expect(a.shipments.find((x) => x.id === "SHP-3")!.notBefore).toEqual([
      { edgeIndex: 1, minute: 311 },
      {
        edgeIndex: 2,
        minute: 367,
        handover: { shipmentId: "SHP-1", minutes: 10 },
      },
    ]);
    expect(a.shipments.find((x) => x.id === "SHP-4")).toEqual({
      id: "SHP-4",
      orderId: "ORD-1",
      skuId: "SKU-BLANKET",
      quantity: 100,
      originId: "HUB-H",
      destinationId: "CUST-C",
      vehicleId: "TRK-4",
      route: ["E-H-PX", "E-PX-C"],
      departMinute: 367,
      handoff: { fromShipmentId: "SHP-1", carrierShipmentId: "SHP-3" },
      status: "planned",
    });

    // Travel already done is unchanged.
    for (const m of [100, 205, 210]) {
      for (const v of ["TRK-1", "TRK-4"]) {
        expect(vehiclePositions(a, m).get(v)!.lngLat).toEqual(
          vehiclePositions(s, m).get(v)!.lngLat,
        );
      }
    }
    // Units are moved, never created or lost, at every minute of the day.
    for (let m = PASSING_MINUTE; m <= 1440; m += 1) {
      expect(units(advanceTo(a, m).snapshot)).toBe(units(s));
    }

    const end = advanceTo(a, 1440);
    expect(
      end.events.map((e) => [e.kind, e.shipmentId, e.minute, e.locationId]),
    ).toEqual([
      ["arrived", "SHP-2", 223, "CUST-E"],
      ["arrived", "SHP-1", 304, "HUB-H"],
      ["departed", "SHP-4", 367, "HUB-H"],
      ["arrived", "SHP-4", 502, "CUST-C"],
      ["arrived", "SHP-3", 527, "CUST-F"],
    ]);
    // Every customer gets exactly what it ordered, the same as without the plan.
    const received = (x: NetworkSnapshot) => {
      const out: Record<string, number> = {};
      for (const sh of x.shipments) {
        if (sh.status !== "delivered" || sh.orderId === undefined) continue;
        out[sh.orderId] = (out[sh.orderId] ?? 0) + sh.quantity;
      }
      return out;
    };
    const without = advanceTo(s, 1440).snapshot;
    expect(received(end.snapshot)).toEqual({
      "ORD-1": 100,
      "ORD-2": 60,
      "ORD-3": 50,
    });
    expect(received(end.snapshot)).toEqual(received(without));
    expect(
      orderImpacts(end.snapshot).map((i) => [
        i.orderId,
        i.status,
        i.revisedEta,
      ]),
    ).toEqual([
      ["ORD-1", "on-time", 502],
      ["ORD-2", "on-time", 223],
      ["ORD-3", "on-time", 527],
    ]);
    // Truck 1 is parked at the hub; Truck 4 stood there for the handover.
    expect(vehiclePositions(end.snapshot, 1440).get("TRK-1")!.atNode).toBe(
      "HUB-H",
    );
    expect(vehiclePositions(a, 360).get("TRK-4")!.hold?.nodeId).toBe("HUB-H");
    // The carried load's timing is Truck 4's own trip.
    const carried = routeTimeline(
      a,
      a.shipments.find((x) => x.id === "SHP-4")!,
    );
    expect(carried.legs.map((l) => l.edge.id)).toEqual(["E-H-PX", "E-PX-C"]);
    expect(carried.arriveMinute).toBe(502);
  });

  it("previewing the plan changes nothing and shows the handover", () => {
    const s = passingAt();
    const before = structuredClone(s);
    const p = previewPlan(s, pickup(), PASSING_MINUTE, passingOps());
    expect(s).toEqual(before);
    if (!p.ok) throw new Error("preview failed");
    expect(
      p.preview.deliveries.map((d) => [d.shipmentId, d.minute, d.receiveAs]),
    ).toEqual([
      ["SHP-1", 304, "handed-over"],
      ["SHP-4", 502, "customer"],
      ["SHP-3", 527, "customer"],
    ]);
    expect(p.preview.totalUnits.after).toBe(p.preview.totalUnits.before);
  });

  it("refuses a pickup once the passing truck has finished its trip", () => {
    // By 600 Truck 4 has delivered its own load at F (507).
    const r = applyPlan(passingAt(600), pickup(), passingOps());
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.rejections.map((x) => x.message)).toContain(
      "Truck 4 is no longer on that trip.",
    );
  });

  it("validation catches a load left at a hub with no truck to take it on", () => {
    const applied = applyPlan(passingAt(), pickup(), passingOps());
    if (!applied.ok) throw new Error("apply failed");
    const orphan = structuredClone(applied.snapshot);
    orphan.shipments = orphan.shipments.filter((x) => x.id !== "SHP-4");
    expect(validateNetwork(orphan).map((v) => v.message)).toContain(
      "Transfer SHP-1 destination: HUB-H is a hub, expected warehouse",
    );
    const short = structuredClone(applied.snapshot);
    short.shipments.find((x) => x.id === "SHP-4")!.quantity = 99;
    expect(validateNetwork(short).map((v) => v.rule)).toContain(
      "handoff-invalid",
    );
  });
});

describe("on the demo corridor", () => {
  const corridor: RecoveryContext = {
    rates: RateCardSchema.parse(rates),
    stretches: RoadStretchesSchema.parse(stretches),
    ops: WarehouseOpsSchema.parse(warehouseOps),
  };

  it("says plainly that no truck passes Etawah to collect the load", () => {
    const s = structuredClone(loadFixture("winter-corridor")!.snapshot);
    const zone = s.fogZones.find((z) => z.id === "FOG-AGE")!;
    const fog: Disruption = {
      id: FOG_ID,
      kind: "fog",
      zoneId: zone.id,
      edgeIds: edgesInZone(s, zone),
      injectedMinute: 40,
      startMinute: 40,
      endMinute: 400,
      effect: { type: "closure" },
      requestDigest: "0".repeat(64),
    };
    s.disruptions = [fog];
    const now = advanceTo(s, 40).snapshot;
    const c = orderRecovery(now, "ORD-1", 40, corridor)!;
    expect(c.options.some((o) => o.strategy === "pickup")).toBe(false);
    expect(c.notOffered).toContainEqual({
      strategy: "pickup",
      reason:
        "No other truck on the road passes Etawah transfer hub on its way, so none can collect the load there.",
    });
  });
});
