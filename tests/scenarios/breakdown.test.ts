import { describe, expect, it } from "vitest";
import type {
  Disruption,
  NetworkSnapshot,
} from "../../packages/contracts/src/index";
import {
  advanceTo,
  applyPlan,
  holdMinutes,
  orderImpacts,
  orderRecovery,
  routeTimeline,
  summarizeInventory,
  validateNetwork,
  vehiclePositions,
} from "../../packages/engine/src/index";
import { loadFixture, recoveryContextFor } from "../../apps/api/src/fixtures";

/**
 * A truck breakdown on the corridor: Truck 1 bursts a tyre when it reaches
 * Jewar on the Yamuna Expressway. It stands there until repaired; the
 * relief plans send the spare truck from Delhi DC to take its load.
 */

const ctx = recoveryContextFor("winter-corridor")!;
const corridor = (): NetworkSnapshot =>
  structuredClone(loadFixture("winter-corridor")!.snapshot);

/** Truck 1 breaks down on reaching `nodeId`, for `minutes`. */
function broken(nodeId: string, minutes: number): NetworkSnapshot {
  const s = corridor();
  const x = s.shipments.find((sh) => sh.id === "SHP-1")!;
  const reach = routeTimeline(s, x).legs.find((l) => l.toNode === nodeId)!;
  const start = Math.ceil(reach.endMinute);
  const d: Disruption = {
    id: "00000000-0000-4000-8000-0000000000b1",
    kind: "breakdown",
    vehicleId: "TRK-1",
    nodeId,
    cause: "tyre-burst",
    edgeIds: [],
    injectedMinute: 0,
    startMinute: start,
    endMinute: start + minutes,
    effect: { type: "closure" },
    requestDigest: "0".repeat(64),
  };
  return { ...s, disruptions: [d] };
}

describe("a truck breakdown", () => {
  it("keeps the truck where it stopped until it is repaired", () => {
    const s = broken("J-JWR", 150);
    const d = s.disruptions[0]!;
    const t = routeTimeline(
      s,
      s.shipments.find((x) => x.id === "SHP-1")!,
    );
    const hold = t.holds.find((h) => h.disruptionId === d.id)!;
    expect(hold.nodeId).toBe("J-JWR");
    expect(hold.endMinute).toBe(d.endMinute);
    const p = vehiclePositions(s, d.startMinute + 30).get("TRK-1")!;
    expect(p.hold?.nodeId).toBe("J-JWR");
    // Other trucks are not held.
    const other = routeTimeline(
      s,
      s.shipments.find((x) => x.id === "SHP-2")!,
    );
    expect(other.holds).toEqual([]);
  });

  it("says so when the truck also waits for a closed road after its repair", () => {
    const s = broken("J-JWR", 150);
    const d = s.disruptions[0]!;
    s.disruptions.push({
      ...d,
      id: "00000000-0000-4000-8000-0000000000b2",
      kind: "accident",
      vehicleId: undefined,
      nodeId: undefined,
      cause: undefined,
      edgeIds: ["E-JWR-MTR"],
      startMinute: 0,
      endMinute: d.endMinute + 120,
    } as Disruption);
    const c = orderRecovery(s, "ORD-1", d.startMinute, ctx)!;
    const wait = c.options.find((o) => o.strategy === "wait")!;
    expect(wait.title).toBe(
      "Wait for Truck 1 to be repaired at Jewar, Yamuna Expressway and for the road to reopen, then continue as planned",
    );
  });

  it("makes the hospital's order late, and the repair wait is not charged", () => {
    const s = broken("J-JWR", 150);
    const impact = orderImpacts(s).find((i) => i.orderId === "ORD-1")!;
    expect(impact.status).toBe("threatened");
    const c = orderRecovery(s, "ORD-1", 0, ctx)!;
    const wait = c.options.find((o) => o.strategy === "wait")!;
    expect(wait.title).toMatch(/^Wait for Truck 1 to be repaired at Jewar/);
    expect(wait.waitingMinutes).toBe(0);
    expect(wait.costs.find((l) => l.kind === "waiting")).toBeUndefined();
    // Another road would not help a truck that cannot move.
    expect(c.options.some((o) => o.strategy === "detour")).toBe(false);
    expect(c.notOffered.map((n) => n.strategy)).toContain("detour");
    const t = routeTimeline(
      s,
      s.shipments.find((x) => x.id === "SHP-1")!,
    );
    expect(holdMinutes(s, t.holds).repair).toBe(150);
  });

  it("offers a rescue from Delhi DC that arrives sooner than waiting", () => {
    const s = broken("J-JWR", 150);
    const c = orderRecovery(s, "ORD-1", 0, ctx)!;
    const wait = c.options.find((o) => o.strategy === "wait")!;
    const rescue = c.options.find(
      (o) => o.strategy === "rescue" && o.rescue?.relief.vehicleId === "TRK-4",
    )!;
    expect(rescue.feasible).toBe(true);
    expect(rescue.rescue!.siteId).toBe("J-JWR");
    expect(rescue.rescue!.relief.fromWarehouseId).toBe("WH-A");
    expect(rescue.arrivals[0]!.eta).toBeLessThan(wait.arrivals[0]!.eta);
    // The load moves across only once both trucks are there.
    expect(rescue.rescue!.transfer.startMinute).toBeGreaterThanOrEqual(
      rescue.rescue!.broken.stopMinute,
    );
    expect(rescue.warnings.join(" ")).toMatch(/e-way bill/);
    expect(rescue.costs.map((l) => l.kind)).toEqual(
      expect.arrayContaining(["distance", "handling", "dispatch", "vehicle"]),
    );
  });

  it("carries out a rescue: the relief truck delivers the same units", () => {
    const s = broken("J-JWR", 150);
    const c = orderRecovery(s, "ORD-1", 0, ctx)!;
    const rescue = c.options.find((o) => o.strategy === "rescue")!;
    const applied = applyPlan(s, rescue, ctx.ops);
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    expect(validateNetwork(applied.snapshot)).toEqual([]);
    const end = advanceTo(applied.snapshot, 1440).snapshot;
    const relief = end.shipments.find(
      (x) => x.collect?.shipmentId === "SHP-1",
    )!;
    expect(relief.status).toBe("delivered");
    expect(relief.deliveredMinute).toBe(rescue.arrivals[0]!.eta);
    const total = (x: NetworkSnapshot) =>
      summarizeInventory(x).map((i) => i.total);
    expect(total(end)).toEqual(total(s));
    // Delhi DC's stock is untouched: the relief truck left empty.
    const delhi = (x: NetworkSnapshot) =>
      x.stock.find((r) => r.warehouseId === "WH-A")!;
    expect(delhi(end)).toEqual(delhi(s));
  });

  it("recovers the stuck load to a warehouse while another supplies the order", () => {
    const s = broken("J-JWR", 150);
    const c = orderRecovery(s, "ORD-1", 0, ctx)!;
    const recover = c.options.find(
      (o) => o.strategy === "recover" && o.feasible,
    )!;
    expect(recover).toBeDefined();
    const supplier = recover.rescue!.supply!.warehouseId;
    const home = recover.rescue!.relief.toId;
    expect(recover.rescue!.relief.vehicleId).not.toBe(
      recover.rescue!.supply!.vehicleId,
    );
    const applied = applyPlan(s, recover, ctx.ops);
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    const end = advanceTo(applied.snapshot, 1440).snapshot;
    const units = (x: NetworkSnapshot, id: string) => {
      const r = x.stock.find((row) => row.warehouseId === id)!;
      return r.available + r.reserved + r.stored;
    };
    // The supplier sent 100; the recovered 100 are back on the relief truck's shelf.
    expect(units(end, supplier)).toBe(units(s, supplier) - 100);
    expect(units(end, home)).toBe(units(s, home) + 100);
    expect(
      orderImpacts(end).find((i) => i.orderId === "ORD-1")!.delivered,
    ).toBe(true);
  });

  it("offers no relief run once the truck is repaired", () => {
    const s = broken("J-JWR", 150);
    const after = advanceTo(s, s.disruptions[0]!.endMinute + 1).snapshot;
    const c = orderRecovery(
      after,
      "ORD-1",
      s.disruptions[0]!.endMinute + 1,
      ctx,
    );
    expect(
      (c?.options ?? []).some(
        (o) => o.strategy === "rescue" || o.strategy === "recover",
      ),
    ).toBe(false);
  });
});

describe("a breakdown, against the trouble around it", () => {
  const fogOn = (
    s: NetworkSnapshot,
    edgeIds: string[],
    start: number,
    end: number,
    effect: Disruption["effect"],
  ): Disruption => ({
    id: "00000000-0000-4000-8000-0000000000f1",
    kind: "fog",
    zoneId: "FOG-YEW",
    edgeIds,
    injectedMinute: 0,
    startMinute: start,
    endMinute: end,
    effect,
    requestDigest: "1".repeat(64),
  });

  it("leaves the network valid once a rescued truck is left by the road, so later plans still apply", () => {
    const s = broken("J-JWR", 150);
    const rescue = orderRecovery(s, "ORD-1", 0, ctx)!.options.find(
      (o) => o.strategy === "rescue",
    )!;
    const applied = applyPlan(s, rescue, ctx.ops);
    if (!applied.ok) throw new Error("rescue refused");
    for (const m of [120, 600, 1440]) {
      expect(validateNetwork(advanceTo(applied.snapshot, m).snapshot)).toEqual(
        [],
      );
    }
    // Fog then makes the Jaipur order late: its plans can still be approved.
    const later = advanceTo(applied.snapshot, 120).snapshot;
    later.disruptions.push(
      fogOn(later, ["E-B-E"], 120, 700, { type: "closure" }),
    );
    const c = orderRecovery(later, "ORD-2", 120, ctx);
    const wait = c?.options.find((o) => o.strategy === "wait");
    if (wait) expect(applyPlan(later, wait, ctx.ops).ok).toBe(true);
  });

  it("breaks down while held at the place by fog, and is repaired from when it broke down", () => {
    const s = broken("J-JWR", 300);
    const d = s.disruptions[0]!;
    // Due to break down at 200, while fog after Jewar holds it there until 400.
    d.startMinute = 200;
    d.endMinute = 500;
    s.disruptions.push(fogOn(s, ["E-JWR-MTR"], 0, 400, { type: "closure" }));
    const t = routeTimeline(
      s,
      s.shipments.find((x) => x.id === "SHP-1")!,
    );
    const repair = t.holds.find((h) => h.disruptionId === d.id)!;
    expect([repair.startMinute, repair.endMinute]).toEqual([400, 500]);
    expect(t.legs.find((l) => l.fromNode === "J-JWR")!.startMinute).toBe(500);
  });

  it("breaks down on arrival when slowed there, with the whole repair, and plans the rescue from then", () => {
    const s = broken("J-JWR", 150);
    const d = s.disruptions[0]!;
    // Light fog on the way to Jewar: the truck gets there late.
    s.disruptions.push(
      fogOn(s, ["E-A-GRN", "E-GRN-JWR"], 0, 1440, {
        type: "slowdown",
        speedPercent: 25,
      }),
    );
    const t = routeTimeline(
      s,
      s.shipments.find((x) => x.id === "SHP-1")!,
    );
    const reach = t.legs.find((l) => l.toNode === "J-JWR")!.endMinute;
    expect(reach).toBeGreaterThan(d.endMinute);
    const repair = t.holds.find((h) => h.disruptionId === d.id)!;
    expect(repair.startMinute).toBeCloseTo(reach, 6);
    expect(repair.endMinute - repair.startMinute).toBeCloseTo(150, 6);
    const rescue = orderRecovery(s, "ORD-1", 0, ctx)!.options.find(
      (o) => o.strategy === "rescue",
    )!;
    expect(rescue.rescue!.broken.stopMinute).toBe(Math.ceil(reach - 1e-6));
    expect(rescue.rescue!.transfer.startMinute).toBeGreaterThanOrEqual(
      rescue.rescue!.broken.stopMinute,
    );
  });
});
