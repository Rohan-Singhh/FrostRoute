import { describe, expect, it } from "vitest";
import type { NetworkSnapshot } from "../../packages/contracts/src/index";
import {
  RouteError,
  advanceTo,
  arrivalMinutes,
  haversineMetres,
  polylineMetres,
  positionAt,
  routeTimeline,
  simMinuteAt,
  summarizeInventory,
  validateNetwork,
  type LngLat,
} from "../../packages/engine/src/index";
import { synthetic } from "../fixtures/synthetic";

// Engine mechanics run on the small synthetic network, whose travel times are
// round numbers. The demo corridor has its own tests in tests/scenarios.
const snapshot = (): NetworkSnapshot => synthetic();
const shipment = (s: NetworkSnapshot, id: string) =>
  s.shipments.find((x) => x.id === id)!;
const metresBetween = (a: LngLat, b: LngLat) => haversineMetres(a, b);

describe("road network data", () => {
  it("is connected: every node reaches every other node", () => {
    const s = snapshot();
    const adjacent = new Map<string, string[]>();
    for (const e of s.roads.edges) {
      adjacent.set(e.from, [...(adjacent.get(e.from) ?? []), e.to]);
      adjacent.set(e.to, [...(adjacent.get(e.to) ?? []), e.from]);
    }
    const seen = new Set(["WH-A"]);
    const queue = ["WH-A"];
    while (queue.length) {
      for (const n of adjacent.get(queue.shift()!) ?? []) {
        if (seen.has(n)) continue;
        seen.add(n);
        queue.push(n);
      }
    }
    const nodes = [
      ...s.locations.map((l) => l.id),
      ...s.roads.junctions.map((j) => j.id),
    ];
    expect([...seen].sort()).toEqual(nodes.sort());
  });

  it("offers an alternate path from B to C that avoids the main road", () => {
    const s = snapshot();
    const alternate = routeTimeline(s, {
      id: "ALT",
      originId: "WH-B",
      destinationId: "CUST-C",
      route: ["E-B-YNR", "E-YNR-SML", "E-SML-C"],
      departMinute: 0,
    });
    const main = new Set(["E-B-KNL", "E-KNL-H", "E-H-D", "E-D-C"]);
    expect(alternate.legs.every((l) => !main.has(l.edge.id))).toBe(true);
    expect(alternate.arriveMinute).toBeGreaterThan(0);
  });

  it("states lengths within 1% of the drawn line times the 1.15 curvature factor", () => {
    for (const e of snapshot().roads.edges) {
      const expected = polylineMetres(e.coordinates as LngLat[]) * 1.15;
      expect(Math.abs(e.lengthMetres - expected) / expected).toBeLessThan(0.01);
    }
  });
});

describe("routeTimeline", () => {
  it("lays SHP-1 from A to C, arriving at 500 minutes", () => {
    const t = routeTimeline(snapshot(), shipment(snapshot(), "SHP-1"));
    expect(t.legs.map((l) => l.toNode)).toEqual([
      "J-RJP",
      "WH-B",
      "J-KNL",
      "HUB-H",
      "WH-D",
      "CUST-C",
    ]);
    expect(t.departMinute).toBe(0);
    expect(t.arriveMinute).toBe(500);
  });

  it("drives an edge backwards when the route enters it at its far end", () => {
    const s = snapshot();
    const t = routeTimeline(s, {
      id: "REV",
      originId: "CUST-C",
      destinationId: "WH-D",
      route: ["E-D-C"],
      departMinute: 10,
    });
    const c = s.locations.find((l) => l.id === "CUST-C")!;
    expect(t.legs[0]!.coordinates[0]).toEqual([c.lng, c.lat]);
    expect(t.arriveMinute).toBe(10 + t.legs[0]!.edge.travelMinutes);
  });

  it("rejects routes that do not connect origin to destination", () => {
    const s = snapshot();
    const base = {
      id: "BAD",
      originId: "WH-A",
      destinationId: "CUST-C",
      departMinute: 0,
    };
    expect(() => routeTimeline(s, { ...base, route: ["E-B-KNL"] })).toThrow(
      RouteError,
    );
    expect(() => routeTimeline(s, { ...base, route: ["E-A-RJP"] })).toThrow(
      /ends at J-RJP/,
    );
    expect(() => routeTimeline(s, { ...base, route: ["E-NOPE"] })).toThrow(
      /unknown road/,
    );
  });
});

describe("positionAt", () => {
  const s = snapshot();
  const t = routeTimeline(s, shipment(s, "SHP-1"));
  const a: LngLat = [75.857, 30.901];
  const b: LngLat = [76.776, 30.378];
  const c: LngLat = [77.271, 28.535];

  it("is at the origin before departure and at the destination after arrival", () => {
    expect(positionAt(t, 0).lngLat).toEqual(a);
    expect(positionAt(t, 500).lngLat).toEqual(c);
    expect(positionAt(t, 900).lngLat).toEqual(c);
  });

  it("reaches B exactly when the second leg ends", () => {
    // 117 + 30 minutes: the end of the second road.
    expect(metresBetween(positionAt(t, 147).lngLat, b)).toBeLessThan(1);
    expect(positionAt(t, 146.5).leg?.edge.id).toBe("E-RJP-B");
  });

  it("moves forward monotonically along the route", () => {
    let last = 0;
    for (let m = 0; m <= 500; m += 5) {
      const travelled = metresBetween(a, positionAt(t, m).lngLat);
      if (m <= 147) expect(travelled).toBeGreaterThanOrEqual(last - 1);
      last = travelled;
    }
  });

  it("is deterministic", () => {
    const again = routeTimeline(snapshot(), shipment(snapshot(), "SHP-1"));
    for (const m of [0, 33.3, 147, 260.75, 499.99]) {
      expect(positionAt(again, m)).toEqual(positionAt(t, m));
    }
  });
});

describe("advanceTo", () => {
  it("departs SHP-2 at minute 150, moving its reserved units onto the truck", () => {
    const before = snapshot();
    const { snapshot: s, events } = advanceTo(before, 150);
    expect(events).toEqual([
      {
        kind: "departed",
        minute: 150,
        shipmentId: "SHP-2",
        vehicleId: "TRK-3",
        locationId: "WH-B",
      },
    ]);
    expect(shipment(s, "SHP-2").status).toBe("in-transit");
    expect(s.stock.find((r) => r.warehouseId === "WH-B")!.reserved).toBe(0);
    expect(s.vehicles.find((v) => v.id === "TRK-3")!.status).toBe("en-route");
    // The input is untouched.
    expect(shipment(before, "SHP-2").status).toBe("planned");
  });

  it("delivers both shipments at their scheduled minutes, in time order", () => {
    const { snapshot: s, events } = advanceTo(snapshot(), 1440);
    expect(events.map((e) => [e.kind, e.shipmentId, e.minute])).toEqual([
      ["departed", "SHP-2", 150],
      ["arrived", "SHP-2", 223],
      ["arrived", "SHP-1", 500],
    ]);
    expect(shipment(s, "SHP-1").deliveredMinute).toBe(500);
    const trk1 = s.vehicles.find((v) => v.id === "TRK-1")!;
    expect([trk1.status, trk1.locationId]).toEqual(["idle", "CUST-C"]);
    expect(validateNetwork(s)).toEqual([]);
  });

  it("changes delivered stock exactly once, however often it is applied", () => {
    const once = advanceTo(snapshot(), 600);
    const twice = advanceTo(once.snapshot, 600);
    const later = advanceTo(twice.snapshot, 900);
    expect(twice.events).toEqual([]);
    expect(later.events).toEqual([]);
    expect(twice.snapshot).toEqual(once.snapshot);
    expect(summarizeInventory(later.snapshot)[0]).toMatchObject({
      delivered: 160,
      inTransit: 0,
      total: 810,
    });
  });

  it("gives the same result in one step or many (no drift from step size)", () => {
    let stepped = snapshot();
    const seen: string[] = [];
    for (let m = 0; m <= 720; m += 7.3) {
      const r = advanceTo(stepped, m);
      stepped = r.snapshot;
      seen.push(
        ...r.events.map((e) => `${e.kind}:${e.shipmentId}:${e.minute}`),
      );
    }
    const direct = advanceTo(snapshot(), 720);
    expect(advanceTo(stepped, 720).snapshot).toEqual(direct.snapshot);
    expect(seen).toEqual(
      direct.events.map((e) => `${e.kind}:${e.shipmentId}:${e.minute}`),
    );
  });

  it("keeps the inventory total constant at every minute", () => {
    for (let m = 0; m <= 1440; m += 60) {
      expect(
        summarizeInventory(advanceTo(snapshot(), m).snapshot)[0]!.total,
      ).toBe(810);
    }
  });

  it("adds a shipment that arrives at a warehouse to that warehouse's stock, not to delivered", () => {
    const s = snapshot();
    s.shipments.push({
      ...shipment(s, "SHP-1"),
      id: "SHP-9",
      orderId: "ORD-1",
      quantity: 1,
      destinationId: "WH-B",
      vehicleId: "TRK-2",
      route: ["E-A-RJP", "E-RJP-B"],
      status: "in-transit",
      departMinute: 0,
    });
    shipment(s, "SHP-1").quantity = 99;
    const after = advanceTo(s, 300).snapshot;
    expect(after.stock.find((r) => r.warehouseId === "WH-B")!.available).toBe(
      301,
    );
    expect(summarizeInventory(after)[0]).toMatchObject({
      delivered: 60,
      total: summarizeInventory(s)[0]!.total,
    });
  });

  it("reports arrival minutes for every shipment", () => {
    expect(Object.fromEntries(arrivalMinutes(snapshot()))).toEqual({
      "SHP-1": 500,
      "SHP-2": 223,
    });
  });
});

describe("simMinuteAt", () => {
  const anchorAt = "2026-12-18T00:00:00.000Z";
  const t0 = Date.parse(anchorAt);

  it("does not move while paused", () => {
    const clock = {
      anchorMinute: 42,
      anchorAt,
      speed: 10 as const,
      running: false,
    };
    expect(simMinuteAt(clock, t0 + 60_000)).toBe(42);
  });

  it("advances speed minutes per second while running, capped at the horizon", () => {
    const clock = {
      anchorMinute: 42,
      anchorAt,
      speed: 10 as const,
      running: true,
    };
    expect(simMinuteAt(clock, t0 + 1500)).toBe(57);
    expect(simMinuteAt(clock, t0 + 10_000_000)).toBe(1440);
    // A reader whose clock is behind the anchor never goes backwards.
    expect(simMinuteAt(clock, t0 - 5000)).toBe(42);
  });
});
