import { describe, expect, it } from "vitest";
import type {
  Disruption,
  NetworkSnapshot,
} from "../../packages/contracts/src/index";
import {
  advanceTo,
  applyPlan,
  orderImpacts,
  orderRecovery,
  routeTimeline,
  validateNetwork,
} from "../../packages/engine/src/index";
import {
  DEFAULT_FIXTURE,
  FIXTURE_IDS,
  HANDOVER_FIXTURE,
  loadFixture,
  recoveryContextFor,
} from "../../apps/api/src/fixtures";
import { journey, oncePerTruck } from "../../apps/web/src/places";
import { firstChoice, onTimePlans } from "../../apps/web/src/policy";
import handover from "../../data/scenarios/handover.json";

/**
 * The handover day's network: the winter corridor with Truck 1 loading the
 * hospital's cartons at Agra and Truck 4 setting off from Agra at 05:30 to
 * restock Kanpur DC through the Etawah transfer hub. When Truck 1 stops
 * with an engine failure at the hub, Truck 4 can take its load on there.
 */

const variant = (): NetworkSnapshot =>
  structuredClone(loadFixture(HANDOVER_FIXTURE)!.snapshot);
const corridor = (): NetworkSnapshot =>
  structuredClone(loadFixture(DEFAULT_FIXTURE)!.snapshot);
const ctx = recoveryContextFor(HANDOVER_FIXTURE)!;

/** Truck 1 breaks down on reaching `nodeId`, as the API builds it; the run moved on to then. */
function brokenAt(s: NetworkSnapshot, nodeId: string, minutes = 480) {
  const x = s.shipments.find((sh) => sh.id === "SHP-1")!;
  const reach = routeTimeline(s, x).legs.find((l) => l.toNode === nodeId)!;
  const start = Math.ceil(reach.endMinute - 1e-6);
  const d: Disruption = {
    id: "00000000-0000-4000-8000-0000000000b7",
    kind: "breakdown",
    vehicleId: "TRK-1",
    nodeId,
    cause: "engine",
    edgeIds: [],
    injectedMinute: 0,
    startMinute: start,
    endMinute: start + minutes,
    effect: { type: "closure" },
    requestDigest: "0".repeat(64),
  };
  return {
    minute: start,
    s: advanceTo({ ...s, disruptions: [d] }, start).snapshot,
  };
}

describe("the handover network", () => {
  it("is a fixture runs can start from, and breaks no rule", () => {
    expect(FIXTURE_IDS).toEqual([DEFAULT_FIXTURE, HANDOVER_FIXTURE]);
    const f = loadFixture(HANDOVER_FIXTURE)!;
    expect(f.id).toBe("winter-corridor-handover");
    expect(f.title).toBe("Winter fog corridor: a passing truck");
    expect(f.provenance).toContain("Invented for the demo");
    expect(validateNetwork(f.snapshot)).toEqual([]);
  });

  it("is the corridor with only the listed trucks, stock and trips changed", () => {
    const v = variant();
    const c = corridor();
    const { vehicles, stock, shipments } = handover.changes;
    expect(v.orders).toEqual(c.orders);
    expect(v.locations).toEqual(c.locations);
    expect(v.warehouses).toEqual(c.warehouses);
    expect(v.roads).toEqual(c.roads);
    expect(v.fogZones).toEqual(c.fogZones);
    const changed = new Set(vehicles.map((x) => x.id));
    expect(v.vehicles.filter((x) => !changed.has(x.id))).toEqual(
      c.vehicles.filter((x) => !changed.has(x.id)),
    );
    expect(v.stock.filter((r) => r.warehouseId !== "WH-B")).toEqual(
      c.stock.filter((r) => r.warehouseId !== "WH-B"),
    );
    expect(stock).toHaveLength(1);
    // Agra's total is unchanged: Truck 4's load is set aside, not added.
    const agra = (s: NetworkSnapshot) =>
      s.stock.find((r) => r.warehouseId === "WH-B")!;
    expect(agra(v).available + agra(v).reserved).toBe(
      agra(c).available + agra(c).reserved,
    );
    const moved = new Set(shipments.map((x) => x.id));
    expect(v.shipments.filter((x) => !moved.has(x.id))).toEqual(
      c.shipments.filter((x) => !moved.has(x.id)),
    );
  });

  it("plays a clear day on time, with Truck 4 passing the hub after Truck 1", () => {
    const v = variant();
    expect(orderImpacts(v).map((i) => [i.orderId, i.status])).toEqual([
      ["ORD-1", "on-time"],
      ["ORD-2", "on-time"],
    ]);
    const hub = (id: string) =>
      Math.ceil(
        routeTimeline(
          v,
          v.shipments.find((x) => x.id === id)!,
        ).legs.find((l) => l.toNode === "HUB-H")!.endMinute,
      );
    expect(hub("SHP-1")).toBe(149); // 07:29
    expect(hub("SHP-3")).toBe(179); // 07:59
  });
});

describe("an engine failure at the Etawah hub", () => {
  const { s, minute } = brokenAt(variant(), "HUB-H");
  const c = orderRecovery(s, "ORD-1", minute, ctx)!;
  const pickup = c.options.find((o) => o.strategy === "pickup")!;
  const wait = c.options.find((o) => o.strategy === "wait")!;

  it("leaves the hospital's cartons 3 h 3 min late if nobody steps in", () => {
    expect(minute).toBe(149);
    const late = wait.arrivals.find((a) => a.orderId === "ORD-1")!;
    expect(late.eta).toBe(873);
    expect(late.minutesLate).toBe(183);
  });

  it("offers Truck 4 to take the load on at the hub: on time and the cheapest plan that is", () => {
    expect(pickup.feasible).toBe(true);
    expect(pickup.title).toBe(
      "Truck 4 collects the load at Etawah transfer hub, drops it at Lucknow city hospital, then goes on to Kanpur DC",
    );
    expect(pickup.arrivals[0]).toMatchObject({
      orderId: "ORD-1",
      eta: 543, // 14:03
      minutesLate: 0,
    });
    // Truck 4 arrives at 07:59; the cartons take an hour off and an hour on.
    expect(pickup.pickup!.transfer).toEqual({
      startMinute: 179,
      unloadMinutes: 60,
      loadMinutes: 60,
      endMinute: 299,
    });
    expect(pickup.pickup!.carrier.arriveMinute).toBe(676); // Kanpur DC, 16:16
    expect(pickup.totalPaise).toBe(549_104); // ₹5,491
    expect(onTimePlans(c)[0]!.id).toBe(pickup.id);
    expect(firstChoice(s, c, "05:00 IST").optionId).toBe(pickup.id);
    // Every other on-time plan costs far more.
    for (const o of onTimePlans(c).slice(1)) {
      expect(o.totalPaise).toBeGreaterThan(4 * pickup.totalPaise);
    }
  });

  it("delivers the cartons on time once approved, and Truck 4's load still reaches Kanpur", () => {
    const applied = applyPlan(s, pickup, ctx.ops);
    if (!applied.ok) throw new Error("the handover was refused");
    expect(validateNetwork(applied.snapshot)).toEqual([]);
    const end = advanceTo(applied.snapshot, 1439).snapshot;
    const impacts = orderImpacts(end);
    expect(impacts[0]!.revisedEta).toBe(543);
    expect(impacts.map((i) => [i.orderId, i.status, i.delivered])).toEqual([
      ["ORD-1", "on-time", true],
      ["ORD-2", "on-time", true],
    ]);
    expect(end.shipments.find((x) => x.id === "SHP-3")!.status).toBe(
      "delivered",
    );
  });

  it("shows each of Truck 4's steps once, though it carries two loads", () => {
    const applied = applyPlan(s, pickup, ctx.ops);
    if (!applied.ok) throw new Error("the handover was refused");
    const live = advanceTo(applied.snapshot, 300).snapshot;
    const trips = live.shipments
      .filter((x) => x.vehicleId === "TRK-4")
      .map((x) => journey(live, x.id)!);
    // Its own restock and the handed-over load: both ride the same truck.
    expect(trips).toHaveLength(2);
    const rows = trips
      .flatMap((j) =>
        j.steps.map((step, i) => ({
          ...step,
          truck: j.truck,
          final: j.delivers && i === j.steps.length - 1,
        })),
      )
      .sort((a, b) => a.minute - b.minute);
    const feed = oncePerTruck(rows);
    expect(feed.map((r) => [r.minute, r.text])).toEqual([
      [30, "Leaves Agra warehouse"],
      [179, "Reaches Truck 1 at Etawah transfer hub"],
      [
        179,
        "Truck 1's 100 cartons are moved across by hand, and the e-way bill is updated to this truck",
      ],
      [299, "Loaded. Drives on from Etawah transfer hub"],
      [387, "Passes Kannauj"],
      [507, "Passes Lucknow"],
      [
        543,
        "Delivers 100 cartons of thermal blankets to Lucknow city hospital",
      ],
      [676, "Delivers 120 cartons of thermal blankets to Kanpur DC"],
    ]);
    // The hospital's delivery still completes the order.
    expect(feed.filter((r) => r.final).map((r) => r.minute)).toEqual([543]);
    // Truck 1 stops at the hub and hands its load over.
    const broken = journey(live, "SHP-1")!;
    expect(broken.role).toBe("Hands its load over");
    expect(broken.steps.at(-1)!.text).toBe(
      "Stops at Etawah transfer hub with its 100 cartons, for Truck 4 to take on",
    );
  });

  it("is never offered on the default corridor, where no truck passes the hub", () => {
    const d = brokenAt(corridor(), "HUB-H");
    const plain = orderRecovery(
      d.s,
      "ORD-1",
      d.minute,
      recoveryContextFor(DEFAULT_FIXTURE)!,
    )!;
    expect(plain.options.some((o) => o.strategy === "pickup")).toBe(false);
    expect(plain.notOffered.find((n) => n.strategy === "pickup")?.reason).toBe(
      "No other truck on the road passes Etawah transfer hub on its way, so none can collect the load there.",
    );
  });
});
