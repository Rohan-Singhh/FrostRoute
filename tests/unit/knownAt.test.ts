import { describe, expect, it } from "vitest";
import type {
  Disruption,
  NetworkSnapshot,
} from "../../packages/contracts/src/index";
import {
  advanceTo,
  breakdownsAhead,
  edgesInZone,
  effectStart,
  knownAt,
  applyPlan,
  orderImpacts,
  orderRecovery,
  planSet,
  routeTimeline,
} from "../../packages/engine/src/index";
import { loadFixture, recoveryContextFor } from "../../apps/api/src/fixtures";
import { stopFor } from "../../apps/web/src/story";
import { eventLabel } from "../../apps/web/src/events";

/**
 * What the dispatcher knows at a minute: forecast road events always, a
 * breakdown only from the minute it holds its truck. Truck 1 reaches Jewar
 * at 06:33 (minute 93).
 */

const ctx = recoveryContextFor("winter-corridor")!;
const corridor = (): NetworkSnapshot =>
  structuredClone(loadFixture("winter-corridor")!.snapshot);

function pileUp(s: NetworkSnapshot, end: number): Disruption {
  return {
    id: "00000000-0000-4000-8000-0000000000a1",
    kind: "accident",
    zoneId: "FOG-YEW",
    edgeIds: edgesInZone(
      s,
      s.fogZones.find((z) => z.id === "FOG-YEW")!,
    ),
    injectedMinute: 0,
    startMinute: 0,
    endMinute: end,
    effect: { type: "closure" },
    requestDigest: "0".repeat(64),
  };
}

function tyreBurst(s: NetworkSnapshot): Disruption {
  const x = s.shipments.find((sh) => sh.id === "SHP-1")!;
  const reach = routeTimeline(s, x).legs.find((l) => l.toNode === "J-JWR")!;
  const start = Math.ceil(reach.endMinute);
  return {
    id: "00000000-0000-4000-8000-0000000000b1",
    kind: "breakdown",
    vehicleId: "TRK-1",
    nodeId: "J-JWR",
    cause: "tyre-burst",
    edgeIds: [],
    injectedMinute: 0,
    startMinute: start,
    endMinute: start + 150,
    effect: { type: "closure" },
    requestDigest: "0".repeat(64),
  };
}

describe("knownAt", () => {
  it("leaves a breakdown out until the minute it happens", () => {
    const s = corridor();
    const d = tyreBurst(s);
    s.disruptions = [d];
    expect(d.startMinute).toBe(93);
    expect(knownAt(s, 0).disruptions).toEqual([]);
    expect(knownAt(s, 92).disruptions).toEqual([]);
    expect(knownAt(s, 93).disruptions).toEqual([d]);
    expect(knownAt(s, 500).disruptions).toEqual([d]);
    expect(breakdownsAhead(s, 92)).toEqual([d]);
    expect(breakdownsAhead(s, 93)).toEqual([]);
  });

  it("keeps fog, pile-ups and limits known ahead, and returns the same snapshot when nothing is hidden", () => {
    const s = corridor();
    const p = { ...pileUp(s, 240), startMinute: 300, endMinute: 400 };
    s.disruptions = [p];
    expect(knownAt(s, 0)).toBe(s);
  });

  it("changes nothing in the run itself: the truck still breaks down", () => {
    const s = corridor();
    const d = tyreBurst(s);
    s.disruptions = [d];
    const copy = structuredClone(s);
    knownAt(s, 0);
    expect(s).toEqual(copy);
    const later = advanceTo(s, 120).snapshot;
    expect(knownAt(later, 120).disruptions).toEqual([d]);
  });

  it("times a breakdown by when the truck really gets there", () => {
    const s = corridor();
    // Due from 06:00, but Truck 1 only reaches Jewar at 06:33.
    const d = { ...tyreBurst(s), startMinute: 60 };
    s.disruptions = [d];
    expect(effectStart(s, d)).toBe(93);
    expect(knownAt(s, 70).disruptions).toEqual([]);
    expect(knownAt(s, 93).disruptions).toEqual([d]);
  });

  it("plans before a breakdown offer no rescue; at it, they do", () => {
    const s = corridor();
    const d = tyreBurst(s);
    s.disruptions = [pileUp(s, 240), d];
    const strategies = (minute: number) => {
      const k = knownAt(advanceTo(s, minute).snapshot, minute);
      return planSet(k, minute, ctx, []).orders.flatMap((o) =>
        o.comparison.options.map((x) => x.strategy),
      );
    };
    const before = strategies(0);
    expect(before.length).toBeGreaterThan(0);
    expect(before).not.toContain("rescue");
    expect(before).not.toContain("recover");
    expect(strategies(d.startMinute)).toContain("rescue");
    // Order impacts before it: the pile-up's delay only.
    const known = orderImpacts(knownAt(s, 0)).find(
      (i) => i.orderId === "ORD-1",
    )!;
    const truth = orderImpacts(s).find((i) => i.orderId === "ORD-1")!;
    expect(known.disruptionIds).toEqual([s.disruptions[0]!.id]);
    expect(truth.revisedEta).toBeGreaterThan(known.revisedEta);
  });

  it("never shows a breakdown the truck no longer reaches, and never stops for it", () => {
    const s = corridor();
    const d = tyreBurst(s);
    s.disruptions = [pileUp(s, 360), d];
    // At 05:00 the pile-up alone is known; the detour avoids Jewar.
    const known = knownAt(s, 0);
    const detour = orderRecovery(known, "ORD-1", 0, ctx)!.options.find(
      (o) => o.strategy === "detour" && o.feasible,
    )!;
    const applied = applyPlan(known, detour, ctx.ops);
    if (!applied.ok) throw new Error("detour did not apply");
    const after = { ...applied.snapshot, disruptions: s.disruptions };
    for (const m of [0, 93, 94, 300, 900]) {
      const k = knownAt(advanceTo(after, m).snapshot, m);
      expect(k.disruptions.map((x) => x.id)).not.toContain(d.id);
    }
    const run = {
      receipts: [
        {
          orderIds: ["ORD-1"],
          arrivals: detour.arrivals,
          totalPaise: detour.totalPaise,
        },
      ] as never,
      snapshot: after,
      settledMinute: 0,
    };
    expect(stopFor(run, 0)?.kind).toBe("end");
    expect(stopFor(run, 100)?.kind).toBe("end");
  });

  it("keeps a breakdown that happened known after its load is taken on", () => {
    const s = corridor();
    const d = tyreBurst(s);
    s.disruptions = [d];
    const at = advanceTo(s, 93).snapshot;
    const known = knownAt(at, 93);
    const rescue = orderRecovery(known, "ORD-1", 93, ctx)!.options.find(
      (o) => o.strategy === "rescue" && o.feasible,
    )!;
    const applied = applyPlan(known, rescue, ctx.ops);
    if (!applied.ok) throw new Error("rescue did not apply");
    for (const m of [93, 150, 300]) {
      const k = knownAt(advanceTo(applied.snapshot, m).snapshot, m);
      const shown = k.disruptions.find((x) => x.id === d.id)!;
      expect(shown).toBeDefined();
      expect(eventLabel(k, shown, m, String).phase).not.toBe("expected");
    }
  });
});
