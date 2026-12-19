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
} from "../../packages/engine/src/index";
import { loadFixture } from "../../apps/api/src/fixtures";
import { clockAt } from "../../apps/web/src/format";
import { eventLabel, eventLine, fogShort } from "../../apps/web/src/events";
import {
  journey,
  stoppedBy,
  tripNow,
  truckDetails,
} from "../../apps/web/src/places";
import { waitWords } from "../../apps/web/src/plans";
import { eventMapLabels } from "../../apps/web/src/map/layers";
import { kpiFigures } from "../../apps/web/src/screens/Kpis";

/**
 * Every label is worded by the event's kind, strength and phase at the
 * minute: three minutes per kind of event (before, during and after).
 * Truck 1 drives Delhi → Jewar (06:33) → Agra (09:03) → Lucknow.
 */

const corridor = (): NetworkSnapshot =>
  structuredClone(loadFixture("winter-corridor")!.snapshot);
const at = (m: number) => clockAt(m, "05:00 IST");
const hhmm = (m: number) => at(m).replace(/ .*$/, "");
const noReceipts = { receipts: [] as ApprovalReceipt[] };
const shipment = (s: NetworkSnapshot) =>
  s.shipments.find((x) => x.vehicleId === "TRK-1" && x.orderId)!.id;

let n = 0;
function event(
  s: NetworkSnapshot,
  d: Partial<Disruption> & Pick<Disruption, "kind">,
): Disruption {
  const zone = s.fogZones.find((z) => z.id === "FOG-AGE")!;
  const full = {
    id: `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`,
    zoneId: "FOG-AGE",
    edgeIds: edgesInZone(s, zone),
    injectedMinute: 0,
    startMinute: 0,
    endMinute: 360,
    effect: { type: "closure" },
    requestDigest: "0".repeat(64),
    ...d,
  } as Disruption;
  s.disruptions = [...s.disruptions, full];
  return full;
}

const tyreBurst = (s: NetworkSnapshot) =>
  event(s, {
    kind: "breakdown",
    zoneId: undefined,
    vehicleId: "TRK-1",
    nodeId: "J-JWR",
    cause: "tyre-burst",
    edgeIds: [],
    startMinute: 93,
    endMinute: 243,
  });
const speedLimit = (s: NetworkSnapshot, start = 0, end = 1440) =>
  event(s, {
    kind: "speed-limit",
    zoneId: undefined,
    ruleId: "upeida-agra-lucknow",
    edgeIds: ["E-B-H", "E-H-KNJ", "E-KNJ-LKO"],
    startMinute: start,
    endMinute: end,
    effect: { type: "slowdown", speedPercent: 90 },
  });

describe("event labels by phase", () => {
  it("a breakdown: unknown before, stopped by its cause, repaired", () => {
    const s = corridor();
    const d = tyreBurst(s);
    const label = (m: number) => eventLabel(s, d, m, hhmm);
    // Before it happens the page does not hold it at all.
    expect(knownAt(s, 30).disruptions).toEqual([]);
    expect(knownAt(s, 93).disruptions).toEqual([d]);
    expect(label(30).tag).not.toMatch(/break|expected/i);
    expect(label(120)).toMatchObject({
      phase: "active",
      short: "Stopped: tyre burst",
      tag: "Truck 1 stopped: tyre burst, until 09:03",
    });
    expect(label(300)).toMatchObject({
      phase: "over",
      short: "Repaired",
      tag: "Repaired at 09:03",
    });
  });

  it("fog that closes a road: expected, closed by fog, reopened", () => {
    const s = corridor();
    const d = event(s, { kind: "fog", startMinute: 60, endMinute: 360 });
    expect(eventLabel(s, d, 30, hhmm).tag).toBe("Fog closes the road at 06:00");
    expect(eventLabel(s, d, 120, hhmm)).toMatchObject({
      short: "Closed by fog",
      tag: "Closed by fog until 11:00",
    });
    expect(eventLabel(s, d, 400, hhmm)).toMatchObject({
      short: "Reopened",
      tag: "Reopened at 11:00",
    });
  });

  it("fog that slows: named by its strength, never thicker than it is", () => {
    const s = corridor();
    const light = event(s, {
      kind: "fog",
      startMinute: 60,
      endMinute: 360,
      effect: { type: "slowdown", speedPercent: 60 },
    });
    expect(fogShort(40)).toBe("Thick fog (40%)");
    expect(eventLabel(s, light, 30, hhmm).tag).toBe(
      "Light fog (60%) from 06:00",
    );
    expect(eventLabel(s, light, 120, hhmm)).toMatchObject({
      short: "Light fog (60%)",
      line: expect.stringMatching(/^Light fog \(trucks at 60% speed\) on /),
    });
    expect(eventLabel(s, light, 400, hhmm).tag).toBe("Fog cleared at 11:00");
    // The banner line says light fog too, not "thick fog".
    expect(eventLine(s, light, hhmm)).toMatch(
      /: light fog \(60%\) until 11:00$/,
    );
  });

  it("a pile-up: expected, closed by a pile-up, reopened", () => {
    const s = corridor();
    const d = event(s, { kind: "accident", startMinute: 60, endMinute: 180 });
    expect(eventLabel(s, d, 30, hhmm).tag).toBe("Pile-up expected, 06:00");
    expect(eventLabel(s, d, 120, hhmm).short).toBe("Closed by a pile-up");
    expect(eventLabel(s, d, 200, hhmm).tag).toBe("Reopened at 08:00");
  });

  it("a speed limit: ahead, in force with its speed, lifted", () => {
    const s = corridor();
    const d = speedLimit(s, 60, 600);
    expect(eventLabel(s, d, 30, hhmm).tag).toBe(
      "Speed limit 50 km/h from 06:00",
    );
    expect(eventLabel(s, d, 120, hhmm).short).toBe("Speed limit 50 km/h");
    expect(eventLabel(s, d, 700, hhmm).tag).toBe(
      "Speed limit 50 km/h lifted at 15:00",
    );
  });
});

describe("map labels", () => {
  it("put each event's words for the minute where it happens", () => {
    const s = corridor();
    event(s, { kind: "fog", startMinute: 60, endMinute: 360 });
    tyreBurst(s);
    // As the page draws them: from the run as known at the minute.
    const labels = (m: number) =>
      eventMapLabels(knownAt(s, m), m, hhmm).map((l) => [l.text, l.tone]);
    expect(labels(30)).toEqual([["Fog closes the road at 06:00", "slate"]]);
    expect(labels(120)).toEqual([
      ["Closed by fog until 11:00", "red"],
      ["Truck 1 stopped: tyre burst, until 09:03", "red"],
    ]);
    expect(labels(400)).toEqual([
      ["Reopened at 11:00", "green"],
      ["Repaired at 09:03", "green"],
    ]);
    // The breakdown's label sits at Jewar.
    const jewar = s.roads.junctions.find((j) => j.id === "J-JWR")!;
    expect(eventMapLabels(s, 0, hhmm)[1]!.lngLat).toEqual([
      jewar.lng,
      jewar.lat,
    ]);
  });
});

describe("truck labels by phase", () => {
  it("no word of a breakdown ahead, a truck stopped by it, then repaired", () => {
    const s = corridor();
    tyreBurst(s);
    const card = (m: number) => {
      const k = knownAt(s, m);
      return truckDetails(k, orderImpacts(k), "TRK-1", m, at)!;
    };
    expect(card(30)).toMatchObject({ state: "on the road", note: null });
    expect(card(120)).toMatchObject({
      state: "broken down at Jewar",
      note: "Tyre burst. Expected to be repaired by 09:03 IST.",
    });
    expect(tripNow(s, shipment(s), 120)!.label).toBe("Stopped: tyre burst");
    expect(stoppedBy(s, "TRK-1", 120)).toBe("breakdown");
    expect(card(300).note).toBe("Repaired at 09:03.");
    expect(stoppedBy(s, "TRK-1", 300)).toBeNull();
  });

  it("thick fog: on the road before, slowed by fog during, on the road after", () => {
    const s = corridor();
    event(s, {
      kind: "fog",
      startMinute: 250,
      endMinute: 330,
      effect: { type: "slowdown", speedPercent: 40 },
    });
    const card = (m: number) =>
      truckDetails(s, orderImpacts(s), "TRK-1", m, at)!;
    expect(card(200).state).toBe("on the road");
    expect(card(280)).toMatchObject({
      state: "slowed by fog",
      note: "Thick fog (40%) until 10:30.",
    });
    expect(tripNow(s, shipment(s), 280)!.label).toMatch(
      /^Slowed by fog: \d+ km\/h \(normally \d+\)$/,
    );
    expect(card(500).state).toBe("on the road");
  });

  it("the speed limit slows a truck only on its roads, and is never called fog", () => {
    const s = corridor();
    speedLimit(s);
    const card = (m: number) =>
      truckDetails(s, orderImpacts(s), "TRK-1", m, at)!;
    expect(card(60).state).toBe("on the road");
    expect(card(300)).toMatchObject({
      state: "slowed by the speed limit",
      note: "Speed limit 50 km/h.",
    });
    expect(tripNow(s, shipment(s), 300)!.label).toMatch(
      /^Slowed by the speed limit: /,
    );
    expect(journey(s, shipment(s))!.steps.map((x) => x.text)).toContainEqual(
      "Slowed by the speed limit after Agra warehouse (50 km/h)",
    );
  });

  it("a road closed by fog, then by a pile-up: stopped by its cause", () => {
    const s = corridor();
    event(s, { kind: "fog", startMinute: 0, endMinute: 360 });
    expect(truckDetails(s, orderImpacts(s), "TRK-1", 100, at)!.state).toBe(
      "on the road",
    );
    expect(tripNow(s, shipment(s), 300)!.label).toBe(
      "Stopped: road closed by fog ahead",
    );
    expect(stoppedBy(s, "TRK-1", 300)).toBe("fog");
    expect(stoppedBy(s, "TRK-1", 500)).toBeNull();

    const p = corridor();
    event(p, { kind: "accident", startMinute: 0, endMinute: 360 });
    expect(tripNow(p, shipment(p), 300)!.label).toBe(
      "Stopped: road closed by a pile-up ahead",
    );
    expect(stoppedBy(p, "TRK-1", 300)).toBe("pile-up");
    expect(truckDetails(p, orderImpacts(p), "TRK-1", 300, at)!.state).toBe(
      "stopped by a pile-up at Agra warehouse",
    );
  });
});

describe("the figures strip", () => {
  it("never counts a late delivery as on time", () => {
    const s = corridor();
    event(s, { kind: "fog", startMinute: 0, endMinute: 360 });
    const end = advanceTo(s, 1440).snapshot;
    const f = kpiFigures(noReceipts, end, orderImpacts(end), 1440);
    expect(f.onTime).toBe(f.orders - 1);
    expect(f.onTimeNote).toBe("1 delivered late");
    expect(f.cartonsAtRisk).toBe(0);
  });

  it("says why trucks stand still: by fog, or broken down", () => {
    const fogged = corridor();
    event(fogged, { kind: "fog", startMinute: 0, endMinute: 360 });
    const now = advanceTo(fogged, 300).snapshot;
    const f = kpiFigures(noReceipts, now, orderImpacts(now), 300);
    expect(f.stoppedNote).toBe("1 stopped by fog");
    expect(f.onTimeNote).toBe("1 will miss the deadline");
    expect(f.cartonsAtRisk).toBe(100);

    const broken = corridor();
    tyreBurst(broken);
    const then = advanceTo(broken, 120).snapshot;
    expect(kpiFigures(noReceipts, then, orderImpacts(then), 120)).toMatchObject(
      { stoppedNote: "1 broken down" },
    );
  });
});

describe("phase boundaries", () => {
  it("an event is on from its first minute and over at its last", () => {
    const s = corridor();
    const d = event(s, { kind: "fog", startMinute: 60, endMinute: 360 });
    expect(eventLabel(s, d, 59, hhmm).phase).toBe("expected");
    expect(eventLabel(s, d, 60, hhmm).phase).toBe("active");
    expect(eventLabel(s, d, 359, hhmm).phase).toBe("active");
    expect(eventLabel(s, d, 360, hhmm).phase).toBe("over");
    const b = tyreBurst(s);
    expect(eventLabel(s, b, 92, hhmm).phase).toBe("expected");
    expect(eventLabel(s, b, 93, hhmm).phase).toBe("active");
    expect(eventLabel(s, b, 243, hhmm).phase).toBe("over");
  });
});

describe("the figures strip at 05:00", () => {
  it("fog already on: one order will miss, no truck stopped yet", () => {
    const s = corridor();
    event(s, { kind: "fog", startMinute: 0, endMinute: 360 });
    expect(kpiFigures(noReceipts, s, orderImpacts(s), 0)).toMatchObject({
      onTime: 1,
      orders: 2,
      onTimeNote: "1 will miss the deadline",
      cartonsAtRisk: 100,
      stoppedNote: "",
    });
  });

  it("a breakdown ahead: at risk, nothing broken down yet", () => {
    const s = corridor();
    tyreBurst(s);
    expect(kpiFigures(noReceipts, s, orderImpacts(s), 0)).toMatchObject({
      onTime: 1,
      cartonsAtRisk: 100,
      stoppedNote: "",
    });
  });
});

describe("the waiting plan's name", () => {
  it("says wait for the road only when a truck would stand at a closed road", () => {
    expect(
      waitWords(
        "Wait at Agra warehouse until the road reopens, then continue as planned",
      ),
    ).toBe("Wait for the road to open");
    expect(
      waitWords(
        "Wait for Truck 1 to be repaired at Jewar, then continue as planned",
      ),
    ).toBe("Wait for the repair");
    expect(
      waitWords(
        "Wait for Truck 1 to be repaired at Jewar and for the road to reopen, then continue as planned",
      ),
    ).toBe("Wait for the repair and the road to open");
    expect(
      waitWords("Keep to the planned route and drive on through the fog"),
    ).toBe("Drive on through the fog");
    expect(
      waitWords("Keep to the planned route and drive on at the speed limit"),
    ).toBe("Drive on at the speed limit");
    expect(waitWords("Keep to the planned route")).toBe(
      "Keep to the planned route",
    );
  });
});
