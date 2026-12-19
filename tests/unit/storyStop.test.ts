import { beforeEach, describe, expect, it } from "vitest";
import type {
  ApprovalReceipt,
  Disruption,
  NetworkSnapshot,
  OrderPlans,
} from "../../packages/contracts/src/index";
import {
  advanceTo,
  applyPlan,
  edgesInZone,
  knownAt,
  orderImpacts,
  orderRecovery,
  routeTimeline,
} from "../../packages/engine/src/index";
import { loadFixture, recoveryContextFor } from "../../apps/api/src/fixtures";
import {
  nextStop,
  statusText,
  stopFor,
  stopShown,
  withoutRecovery,
} from "../../apps/web/src/story";
import { orderStatus, orderStatuses } from "../../apps/web/src/status";
import {
  freshEvents,
  loadCosts,
  loadDayEvents,
  saveCosts,
  saveDayEvents,
} from "../../apps/web/src/runStore";
import type { DayEvent } from "../../apps/web/src/events";

const ctx = recoveryContextFor("winter-corridor")!;
const corridor = (): NetworkSnapshot =>
  structuredClone(loadFixture("winter-corridor")!.snapshot);
const noReceipts = { receipts: [] as ApprovalReceipt[] };

function fog(s: NetworkSnapshot, start = 0, end = 360): Disruption {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    kind: "fog",
    zoneId: "FOG-AGE",
    edgeIds: edgesInZone(
      s,
      s.fogZones.find((z) => z.id === "FOG-AGE")!,
    ),
    injectedMinute: 0,
    startMinute: start,
    endMinute: end,
    effect: { type: "closure" },
    requestDigest: "0".repeat(64),
  };
}

function breakdownAtJewar(s: NetworkSnapshot): Disruption {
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

/** A run as stored at minute 0, with these events. */
const runWith = (s: NetworkSnapshot) => ({
  receipts: [] as ApprovalReceipt[],
  snapshot: s,
  settledMinute: 0,
});

describe("where the guided day stops", () => {
  it("stops at once for fog that already threatens a delivery", () => {
    const s = corridor();
    s.disruptions = [fog(s)];
    expect(stopFor(runWith(s), 0)).toEqual({ kind: "decision", minute: 0 });
  });

  it("plays to the breakdown and stops when it happens", () => {
    const s = corridor();
    const d = breakdownAtJewar(s);
    s.disruptions = [d];
    expect(stopFor(runWith(s), 0)).toEqual({
      kind: "decision",
      minute: d.startMinute,
    });
    // At that minute the decision is needed now: no further play.
    expect(stopFor(runWith(s), d.startMinute)).toEqual({
      kind: "decision",
      minute: d.startMinute,
    });
  });

  it("a pile-up at 05:00 and a tyre burst later: decides for the pile-up, then again when the tyre bursts", () => {
    const s = corridor();
    const pile: Disruption = {
      ...fog(s, 0, 240),
      id: "00000000-0000-4000-8000-0000000000a1",
      kind: "accident",
      zoneId: "FOG-YEW",
      edgeIds: edgesInZone(
        s,
        s.fogZones.find((z) => z.id === "FOG-YEW")!,
      ),
    };
    const d = breakdownAtJewar(s);
    s.disruptions = [pile, d];
    expect(stopFor(runWith(s), 0)).toEqual({ kind: "decision", minute: 0 });
    // The 05:00 decision knows only the pile-up.
    const known = knownAt(s, 0);
    const c = orderRecovery(known, "ORD-1", 0, ctx)!;
    expect(c.options.map((o) => o.strategy)).not.toContain("rescue");
    // Wait for the road, approved as late as that: the tyre burst then makes
    // it later still, so the clock stops again when it happens.
    const wait = c.options.find((o) => o.strategy === "wait")!;
    const applied = applyPlan(known, wait, ctx.ops);
    if (!applied.ok) throw new Error("wait did not apply");
    const after = { ...applied.snapshot, disruptions: s.disruptions };
    const receipt = {
      orderIds: ["ORD-1"],
      arrivals: wait.arrivals.map((a) => ({ orderId: a.orderId, eta: a.eta })),
      totalPaise: wait.totalPaise,
    } as unknown as ApprovalReceipt;
    const approved = { ...runWith(after), receipts: [receipt] };
    expect(stopFor(approved, 0)).toEqual({
      kind: "decision",
      minute: d.startMinute,
    });
    // Continuing without a fix: the order was left late, and the tyre burst
    // makes it later than that, so it stops there too.
    expect(stopFor(runWith(s), 0, true)).toEqual({
      kind: "decision",
      minute: d.startMinute,
    });
  });

  it("does not stop for a breakdown that changes nothing for an order left late", () => {
    const s = corridor();
    const pile: Disruption = {
      ...fog(s, 0, 360),
      id: "00000000-0000-4000-8000-0000000000a1",
      kind: "accident",
      zoneId: "FOG-YEW",
      edgeIds: edgesInZone(
        s,
        s.fogZones.find((z) => z.id === "FOG-YEW")!,
      ),
    };
    s.disruptions = [pile, breakdownAtJewar(s)];
    // Repaired at 09:03, before the road reopens at 11:00: no later.
    const stop = stopFor(runWith(s), 0, true);
    expect(stop?.kind).toBe("end");
  });

  it("never explains a stop the page cannot know about", () => {
    const s = corridor();
    const d = breakdownAtJewar(s);
    s.disruptions = [d];
    const known = knownAt(s, 0);
    const impacts = orderImpacts(known);
    const statuses = orderStatuses(noReceipts, known, impacts, 0);
    expect(stopShown(statuses, impacts, d.startMinute)).toBe(false);
    const last = Math.ceil(Math.max(...impacts.map((i) => i.revisedEta)));
    expect(stopShown(statuses, impacts, last)).toBe(true);
  });

  it("plays a clear day to the last delivery, then has nothing left", () => {
    const s = corridor();
    const last = Math.max(...orderImpacts(s).map((i) => i.revisedEta));
    expect(stopFor(runWith(s), 0)).toEqual({ kind: "end", minute: last });
    expect(stopFor(runWith(s), last)).toBeNull();
  });

  it("continues without intervention until the late order arrives", () => {
    const s = corridor();
    s.disruptions = [fog(s)];
    const late = orderImpacts(s).find((i) => i.orderId === "ORD-1")!;
    expect(late.minutesLate).toBe(63);
    expect(stopFor(runWith(s), 0, true)).toEqual({
      kind: "end",
      minute: late.revisedEta,
    });
    // There the order is delivered late, and stays late.
    const end = advanceTo(s, late.revisedEta).snapshot;
    const done = orderStatus(
      noReceipts,
      end,
      orderImpacts(end).find((i) => i.orderId === "ORD-1")!,
      late.revisedEta,
    );
    expect(done.state).toBe("delivered-late");
    expect(statusText(done)).toBe("Delivered late (by 1 h 3 min)");
    expect(stopFor(runWith(end), late.revisedEta)).toBeNull();
  });

  it("ignores only the orders left late, not other trouble", () => {
    const s = corridor();
    s.disruptions = [fog(s)];
    const impacts = orderImpacts(s);
    expect(nextStop(noReceipts, s, impacts, 0, ["ORD-1"])?.kind).toBe("end");
    expect(nextStop(noReceipts, s, impacts, 0, ["ORD-2"])).toEqual({
      kind: "decision",
      minute: 0,
    });
  });
});

describe("status words", () => {
  it("names every state, with its lateness where it matters", () => {
    const s = corridor();
    s.disruptions = [fog(s)];
    const [first] = orderStatuses(noReceipts, s, orderImpacts(s), 0);
    expect(statusText(first!)).toBe("Decision needed: 1 h 3 min late");
    const clear = corridor();
    const all = orderStatuses(noReceipts, clear, orderImpacts(clear), 0);
    expect(all.map(statusText)).toEqual(["On time", "On time"]);
  });
});

describe("without recovery", () => {
  it("is the waiting plan's arrival", () => {
    const s = corridor();
    s.disruptions = [fog(s)];
    const c = orderRecovery(s, "ORD-1", 0, ctx)!;
    const wait = c.options.find((o) => o.strategy === "wait" && o.feasible)!;
    const plans = { comparison: c, baselineId: wait.id } as Pick<
      OrderPlans,
      "comparison" | "baselineId"
    >;
    const w = withoutRecovery(plans, orderImpacts(s));
    expect(w).toEqual(
      wait.arrivals.map((a) => ({
        orderId: a.orderId,
        eta: a.eta,
        minutesLate: a.minutesLate,
      })),
    );
    expect(w[0]!.minutesLate).toBeGreaterThan(0);
  });

  it("falls back to the order's current arrival when waiting is not possible", () => {
    const s = corridor();
    s.disruptions = [fog(s)];
    const c = orderRecovery(s, "ORD-1", 0, ctx)!;
    const impacts = orderImpacts(s);
    const plans = {
      comparison: {
        ...c,
        options: c.options.filter((o) => o.strategy !== "wait"),
      },
      baselineId: null,
    };
    const i = impacts.find((x) => x.orderId === "ORD-1")!;
    expect(withoutRecovery(plans, impacts)).toEqual([
      { orderId: "ORD-1", eta: i.revisedEta, minutesLate: 63 },
    ]);
  });
});

describe("kept in the browser", () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    globalThis.localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear(),
      key: () => null,
      length: 0,
    } as Storage;
  });

  it("keeps the waiting arrival with the receipt's costs", () => {
    const waiting = [{ orderId: "ORD-1", eta: 753, minutesLate: 63 }];
    saveCosts("r1", { lines: [], totalPaise: 100, partial: false, waiting });
    expect(loadCosts("r1")?.waiting).toEqual(waiting);
    expect(loadCosts("r2")).toBeNull();
  });

  it("keeps the day's events by run, and replays them with new IDs", () => {
    const events: DayEvent[] = [
      {
        eventId: "00000000-0000-4000-8000-000000000001",
        kind: "speed-limit",
        ruleId: "R-1",
      },
    ];
    expect(loadDayEvents("run-a")).toBeNull();
    saveDayEvents("run-a", events);
    expect(loadDayEvents("run-a")).toEqual(events);
    expect(loadDayEvents("run-b")).toBeNull();
    const fresh = freshEvents(events);
    expect(fresh[0]!.eventId).not.toBe(events[0]!.eventId);
    expect({ ...fresh[0], eventId: "x" }).toEqual({
      ...events[0],
      eventId: "x",
    });
  });
});
