import { describe, expect, it } from "vitest";
import type { NetworkSnapshot } from "../../packages/contracts/src/index";
import {
  advanceTo,
  edgesInZone,
  orderImpacts,
} from "../../packages/engine/src/index";
import { loadFixture } from "../../apps/api/src/fixtures";
import { clockAt } from "../../apps/web/src/format";
import {
  journey,
  tripNow,
  placeDetails,
  truckDetails,
  truckRole,
} from "../../apps/web/src/places";

const corridor = (): NetworkSnapshot =>
  structuredClone(loadFixture("winter-corridor")!.snapshot);
const at = (m: number) => clockAt(m, "05:00 IST");
const details = (s: NetworkSnapshot, id: string) =>
  placeDetails(s, orderImpacts(s), id, at)!;
function withFog(
  s: NetworkSnapshot,
  zoneId: string,
  start: number,
  end: number,
): NetworkSnapshot {
  const zone = s.fogZones.find((z) => z.id === zoneId)!;
  return {
    ...s,
    disruptions: [
      {
        id: "00000000-0000-4000-8000-000000000001",
        kind: "fog",
        zoneId,
        edgeIds: edgesInZone(s, zone),
        injectedMinute: start,
        startMinute: start,
        endMinute: end,
        effect: { type: "closure" },
        requestDigest: "0".repeat(64),
      },
    ],
  };
}
const stock = (s: NetworkSnapshot, wh: string) =>
  s.stock.find((r) => r.warehouseId === wh)!;

describe("place details", () => {
  it("shows a warehouse's shelf stock and what is set aside, from the ledger", () => {
    const s = corridor();
    const agra = details(s, "WH-B");
    expect(agra.kind).toBe("Warehouse");
    expect(agra.lines).toContain(
      `${stock(s, "WH-B").available} cartons of thermal blankets on the shelf`,
    );
    expect(agra.lines).toContain(
      `${stock(s, "WH-B").reserved} set aside for orders not yet picked up`,
    );
    expect(agra.lines.join(" ")).toMatch(/Truck 3 leaves at 07:00 IST/);
  });

  it("updates when a truck leaves: the set-aside units go with it", () => {
    const s = advanceTo(corridor(), 130).snapshot;
    const agra = details(s, "WH-B");
    expect(stock(s, "WH-B").reserved).toBe(0);
    expect(agra.lines.join(" ")).not.toMatch(/set aside/);
    expect(agra.lines.join(" ")).toMatch(/Truck 3 left at 07:00 IST/);
  });

  it("shows a customer's need, deadline and expected arrival", () => {
    const s = corridor();
    const i = orderImpacts(s).find((x) => x.orderId === "ORD-1")!;
    expect(details(s, "CUST-C").lines).toEqual([
      `Needs 100 cartons of thermal blankets by ${at(i.deadlineMinute)} (hard deadline)`,
      `Expected ${at(i.revisedEta)}`,
    ]);
  });

  it("shows what was received once delivered", () => {
    const s = advanceTo(corridor(), 1440).snapshot;
    expect(details(s, "CUST-E").lines.join(" ")).toMatch(
      /^Needs 60 cartons .* Received 60 cartons at/,
    );
  });

  it("names the spare truck parked at Kanpur", () => {
    const s = corridor();
    expect(details(s, "WH-D").lines).toContain("Truck 2 is parked here");
    expect(truckRole(s, "TRK-2", at)).toBe(
      "parked at Kanpur DC with no job: a spare truck",
    );
    expect(truckRole(s, "TRK-1", at)).toBe(
      "carrying 100 cartons for Lucknow city hospital",
    );
    expect(truckRole(s, "TRK-3", at)).toBe(
      "waits at Agra warehouse to leave at 07:00 IST with 60 cartons for Jaipur store",
    );
  });

  it("returns null for an unknown place", () => {
    expect(placeDetails(corridor(), [], "NOPE", at)).toBeNull();
  });
});

describe("truck details", () => {
  it("says what a truck carries, where to, and how full it is", () => {
    const s = corridor();
    const t = truckDetails(s, orderImpacts(s), "TRK-1", 0, at)!;
    expect(t.state).toBe("on the road");
    expect(t.loads[0]).toMatch(
      /^Carrying 100 cartons of thermal blankets to Lucknow city hospital, arriving /,
    );
    // 100 cartons at 12 kg and 60 L each.
    expect([t.grams, t.capacityGrams]).toEqual([1_200_000, 9_000_000]);
    expect([t.litres, t.capacityLitres]).toEqual([6_000, 30_000]);
  });

  it("calls a truck with no job free, and one held by fog stuck", () => {
    const s = corridor();
    expect(truckDetails(s, orderImpacts(s), "TRK-2", 0, at)).toMatchObject({
      state: "free at Kanpur DC",
      loads: [],
      grams: 0,
    });
    const fogged = withFog(s, "FOG-AGE", 0, 360);
    const t = truckDetails(fogged, orderImpacts(fogged), "TRK-1", 300, at)!;
    expect(t.state).toBe("stopped by fog at Agra warehouse");
    expect(t.note).toBe(
      "The road ahead is closed. Waiting for it to reopen at 11:00 IST.",
    );
  });
});

describe("journey", () => {
  const delivery = (s: NetworkSnapshot) =>
    s.shipments.find((x) => x.vehicleId === "TRK-1" && x.orderId)!;

  it("lists a trip's steps in time order, ending at the delivery", () => {
    const s = corridor();
    const j = journey(s, delivery(s).id)!;
    expect(j.truck).toBe("Truck 1");
    expect(j.delivers).toBe(true);
    expect(j.steps[0]!.text).toBe("Leaves Delhi DC");
    expect(j.steps.at(-1)!.text).toBe(
      "Delivers 100 cartons of thermal blankets to Lucknow city hospital",
    );
    // The delivery step is the order's arrival as the engine reports it.
    const impact = orderImpacts(s).find((i) => i.orderId === j.orderId)!;
    expect(j.steps.at(-1)!.minute).toBe(impact.revisedEta);
    const minutes = j.steps.map((x) => x.minute);
    expect(minutes).toEqual([...minutes].sort((a, b) => a - b));
  });

  it("shows the stop for a closed road and when it reopens", () => {
    const s = withFog(corridor(), "FOG-AGE", 0, 360);
    const j = journey(s, delivery(s).id)!;
    const stop = j.steps.find((x) => x.text.startsWith("Stops at"))!;
    expect(stop.text).toBe(
      "Stops at Agra warehouse: the road ahead is closed by fog",
    );
    expect(j.steps.find((x) => x.text.startsWith("The road reopens"))).toEqual({
      minute: 360,
      text: "The road reopens. Drives on from Agra warehouse",
    });
    const impact = orderImpacts(s).find((i) => i.orderId === j.orderId)!;
    expect(j.arriveMinute).toBe(impact.revisedEta);
  });

  it("notes the fog that slows a trip down", () => {
    const s = withFog(corridor(), "FOG-AGE", 0, 360);
    s.disruptions[0]!.effect = { type: "slowdown", speedPercent: 40 };
    const j = journey(s, delivery(s).id)!;
    expect(
      j.steps.some((x) =>
        /^Slowed by thick fog \(40%\) after .+$/.test(x.text),
      ),
    ).toBe(true);
  });
});

describe("trip now", () => {
  const delivery = (s: NetworkSnapshot) =>
    s.shipments.find((x) => x.vehicleId === "TRK-1" && x.orderId)!;

  it("reads speed, distance and the next stop while driving", () => {
    const s = corridor();
    const t = tripNow(s, delivery(s).id, 60)!;
    expect(t.status).toBe("driving");
    expect(t.speedKmh).toBeGreaterThan(20);
    expect(t.kmDone).toBeGreaterThan(0);
    expect(t.kmDone).toBeLessThan(t.kmTotal);
    expect(t.next!.minute).toBeGreaterThan(60);
    const done = tripNow(s, delivery(s).id, 1440)!;
    expect(done.status).toBe("arrived");
    expect(done.kmDone).toBe(done.kmTotal);
  });

  it("says when a closed road stops the truck and fog slows it", () => {
    const closed = withFog(corridor(), "FOG-AGE", 0, 360);
    const held = journey(closed, delivery(closed).id)!;
    const stop = held.steps.find((x) => x.text.startsWith("Stops at"))!;
    expect(tripNow(closed, delivery(closed).id, stop.minute + 1)).toMatchObject(
      { status: "held", speedKmh: 0 },
    );
    const thick = withFog(corridor(), "FOG-AGE", 0, 600);
    thick.disruptions[0]!.effect = { type: "slowdown", speedPercent: 40 };
    const j = journey(thick, delivery(thick).id)!;
    const slow = j.steps.find((x) => x.text.startsWith("Slowed by"))!;
    const t = tripNow(thick, delivery(thick).id, slow.minute + 5)!;
    expect(t.status).toBe("slowed");
    expect(t.label).toMatch(/^Slowed by fog: \d+ km\/h \(normally \d+\)$/);
  });
});
