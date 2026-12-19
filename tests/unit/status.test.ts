import { describe, expect, it } from "vitest";
import type {
  ApprovalReceipt,
  Disruption,
  NetworkSnapshot,
} from "../../packages/contracts/src/index";
import {
  advanceTo,
  edgesInZone,
  knownAt,
  orderImpacts,
  orderRecovery,
  routeTimeline,
} from "../../packages/engine/src/index";
import { loadFixture, recoveryContextFor } from "../../apps/api/src/fixtures";
import {
  dayOutcome,
  decisionMinute,
  orderStatus,
} from "../../apps/web/src/status";
import {
  firstChoice,
  needsLateAcceptance,
  policyFor,
} from "../../apps/web/src/policy";
import {
  eventLabel,
  eventPhase,
  slowdownWords,
} from "../../apps/web/src/events";
import { clockAt } from "../../apps/web/src/format";
import {
  dayCostWords,
  delayCostsAt,
  delayWords,
  orderPenalty,
} from "../../apps/web/src/costs";

const ctx = recoveryContextFor("winter-corridor")!;
const corridor = (): NetworkSnapshot =>
  structuredClone(loadFixture("winter-corridor")!.snapshot);
const hhmm = (m: number) => clockAt(m, "05:00 IST").replace(/ .*$/, "");
const noReceipts = { receipts: [] as ApprovalReceipt[] };

function fog(
  s: NetworkSnapshot,
  zoneId: string,
  start: number,
  end: number,
  effect: Disruption["effect"] = { type: "closure" },
): Disruption {
  return {
    id: `00000000-0000-4000-8000-00000000${String(start).padStart(4, "0")}`,
    kind: "fog",
    zoneId,
    edgeIds: edgesInZone(
      s,
      s.fogZones.find((z) => z.id === zoneId)!,
    ),
    injectedMinute: 0,
    startMinute: start,
    endMinute: end,
    effect,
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

const hospital = (s: NetworkSnapshot, minute: number) =>
  orderStatus(
    noReceipts,
    s,
    orderImpacts(s).find((i) => i.orderId === "ORD-1")!,
    minute,
  );

describe("order status", () => {
  it("is on time with no trouble, and delivered on time at the end", () => {
    const s = corridor();
    expect(hospital(s, 0).state).toBe("on-time");
    const end = advanceTo(s, 1440).snapshot;
    expect(hospital(end, 1440).state).toBe("delivered-on-time");
    expect(dayOutcome(noReceipts, end, orderImpacts(end), 1440).headline).toBe(
      "All deliveries on time",
    );
  });

  it("needs a decision under fog, and stays late once delivered late", () => {
    const s = corridor();
    s.disruptions = [fog(s, "FOG-AGE", 0, 360)];
    expect(hospital(s, 0).state).toBe("decision-needed");
    expect(decisionMinute(noReceipts, s, orderImpacts(s), 0)).toBe(0);
    const end = advanceTo(s, 1440).snapshot;
    const late = hospital(end, 1440);
    expect(late.state).toBe("delivered-late");
    expect(late.minutesLate).toBe(63);
    expect(dayOutcome(noReceipts, end, orderImpacts(end), 1440).headline).toBe(
      "Completed with 1 missed deadline",
    );
  });

  it("knows nothing of a breakdown before it happens, and needs a decision when it does", () => {
    const s = corridor();
    const d = breakdownAtJewar(s);
    s.disruptions = [d];
    // As the page sees it: the run without the breakdown still ahead.
    const known = knownAt(s, d.startMinute - 1);
    expect(known.disruptions).toEqual([]);
    expect(hospital(known, 0).state).toBe("on-time");
    expect(decisionMinute(noReceipts, known, orderImpacts(known), 0)).toBe(
      null,
    );
    const at = knownAt(advanceTo(s, d.startMinute).snapshot, d.startMinute);
    expect(at.disruptions.map((x) => x.id)).toEqual([d.id]);
    expect(hospital(at, d.startMinute).state).toBe("decision-needed");
  });

  it("expects trouble before forecast fog starts", () => {
    const s = corridor();
    // Fog ahead of Truck 1 on the Yamuna Expressway, an hour after 05:00.
    const f = fog(s, "FOG-YEW", 60, 600);
    s.disruptions = [f];
    const before = hospital(knownAt(s, 0), 0);
    expect(before.state).toBe("trouble-expected");
    expect(before.causeMinute).toBe(60);
  });

  it("is recovery underway once an approved plan covers it", () => {
    const s = corridor();
    s.disruptions = [fog(s, "FOG-AGE", 0, 360)];
    const impact = orderImpacts(s).find((i) => i.orderId === "ORD-1")!;
    const receipt = {
      orderIds: ["ORD-1"],
      arrivals: [{ orderId: "ORD-1", eta: impact.revisedEta }],
      totalPaise: 68_314,
    } as unknown as ApprovalReceipt;
    expect(orderStatus({ receipts: [receipt] }, s, impact, 0).state).toBe(
      "recovery-underway",
    );
  });
});

describe("delivery policy", () => {
  it("puts the cheapest on-time plan first for a hard deadline", () => {
    const s = corridor();
    s.disruptions = [fog(s, "FOG-AGE", 0, 360)];
    expect(policyFor(s, "ORD-1")).toBe("must-meet");
    const c = orderRecovery(s, "ORD-1", 0, ctx)!;
    const first = firstChoice(s, c, "05:00 IST");
    const chosen = c.options.find((o) => o.id === first.optionId)!;
    expect(chosen.arrivals[0]!.minutesLate).toBe(0);
    const onTime = c.options.filter(
      (o) => o.feasible && o.arrivals[0]!.minutesLate === 0,
    );
    expect(chosen.totalPaise).toBe(
      Math.min(...onTime.map((o) => o.totalPaise)),
    );
    expect(first.badge).toBe("Cheapest plan that meets 16:30");
    const wait = c.options.find((o) => o.strategy === "wait")!;
    expect(needsLateAcceptance(s, c, wait)).toBe(true);
    expect(needsLateAcceptance(s, c, chosen)).toBe(false);
  });

  it("chooses nothing when no plan meets a hard deadline, and says so", () => {
    const s = corridor();
    s.disruptions = [fog(s, "FOG-AGE", 0, 360)];
    // No free stock and no spare trucks anywhere: only late plans remain.
    for (const r of s.stock) {
      r.reserved += r.available;
      r.available = 0;
    }
    const c = orderRecovery(s, "ORD-1", 0, ctx)!;
    const first = firstChoice(s, c, "05:00 IST");
    expect(first.optionId).toBeNull();
    expect(first.noneOnTime).toBe(true);
    expect(first.rule).toMatch(/^No plan meets 16:30/);
  });

  it("puts the lowest total cost first for a soft deadline", () => {
    const s = corridor();
    s.disruptions = [
      {
        ...fog(s, "FOG-AGE", 0, 600),
        edgeIds: ["E-B-E"],
      },
    ];
    expect(policyFor(s, "ORD-2")).toBe("delay-allowed");
    const c = orderRecovery(s, "ORD-2", 0, ctx);
    if (!c) return;
    const first = firstChoice(s, c, "05:00 IST");
    expect(first.optionId).toBe(c.recommendedId);
    expect(first.badge).toBe("Lowest total cost, late penalty included");
  });
});

describe("event labels", () => {
  it("never says a breakdown is coming; stopped, then repaired", () => {
    const s = corridor();
    const d = breakdownAtJewar(s);
    s.disruptions = [d];
    expect(eventPhase(s, d, 0)).toBe("expected");
    expect(eventLabel(s, d, 0, hhmm).line).toBe("Truck 1 is on the road");
    const { short, line, tag } = eventLabel(s, d, 0, hhmm);
    expect([short, line, tag].join(" ")).not.toMatch(/break|expected|Jewar/i);
    expect(eventLabel(s, d, d.startMinute + 10, hhmm).short).toBe(
      "Stopped: tyre burst",
    );
    expect(eventLabel(s, d, d.endMinute + 10, hhmm).line).toMatch(
      /^Truck 1 was repaired at Jewar/,
    );
  });

  it("names fog by its strength, and a reopened road as reopened", () => {
    const s = corridor();
    const light = fog(s, "FOG-AGE", 0, 120, {
      type: "slowdown",
      speedPercent: 60,
    });
    expect(slowdownWords(60)).toBe("Light fog (trucks at 60% speed)");
    expect(eventLabel(s, light, 30, hhmm).short).toBe("Light fog (60%)");
    const closed = fog(s, "FOG-AGE", 0, 120);
    expect(eventLabel(s, closed, 30, hhmm).short).toBe("Closed by fog");
    expect(eventLabel(s, closed, 200, hhmm).line).toMatch(/reopened at 07:00$/);
  });
});

describe("what a delay costs when nothing is done", () => {
  it("prices the waiting plan for an order at risk, penalty included", () => {
    const s = corridor();
    s.disruptions = [fog(s, "FOG-AGE", 0, 360)];
    const [d] = delayCostsAt(s, 0, new Set(), ctx);
    expect(d?.orderId).toBe("ORD-1");
    // 63 min late at Rs 500 an hour.
    expect(d?.penaltyPaise).toBe(52_500);
    expect(orderPenalty(s, "ORD-1", 63)).toBe(52_500);
    expect(d!.totalPaise).toBeGreaterThan(d!.penaltyPaise);
    // An order with an approved plan is left out.
    expect(delayCostsAt(s, 0, new Set(["ORD-1"]), ctx)).toEqual([]);
  });

  it("never lets doing nothing read as free", () => {
    expect(delayWords({ totalPaise: 68_314, penaltyPaise: 52_500 })).toBe(
      "no recovery plan · the delay cost ₹683 (₹525 late penalty, ₹158 driver time)",
    );
    expect(delayWords({ totalPaise: 52_500, penaltyPaise: 52_500 })).toBe(
      "no recovery plan · late penalty ₹525",
    );
    expect(dayCostWords(0, 68_314)).toBe(
      "No recovery plan approved. The delay cost ₹683.",
    );
    expect(dayCostWords(2_253_970, 0)).toBe("Approved plans: ₹22,540 extra.");
    expect(dayCostWords(2_253_970, 52_500)).toBe(
      "Approved plans: ₹22,540 extra. Delays without a plan: ₹525.",
    );
    expect(dayCostWords(0, 0)).toBe("No extra cost.");
  });
});
