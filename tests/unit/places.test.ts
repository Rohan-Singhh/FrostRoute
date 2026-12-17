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
      `${stock(s, "WH-B").available} units of thermal blankets on the shelf`,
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
      `Needs 100 units of thermal blankets by ${at(i.deadlineMinute)} (hard deadline)`,
      `Expected ${at(i.revisedEta)}`,
    ]);
  });

  it("shows what was received once delivered", () => {
    const s = advanceTo(corridor(), 1440).snapshot;
    expect(details(s, "CUST-E").lines.join(" ")).toMatch(
      /^Needs 60 .* Received 60 at/,
    );
  });

  it("names the spare truck parked at Kanpur", () => {
    const s = corridor();
    expect(details(s, "WH-D").lines).toContain("Truck 2 is parked here");
    expect(truckRole(s, "TRK-2", at)).toBe(
      "parked at Kanpur DC with no job: a spare truck",
    );
    expect(truckRole(s, "TRK-1", at)).toBe(
      "carrying 100 units for Lucknow city hospital",
    );
    expect(truckRole(s, "TRK-3", at)).toBe(
      "waits at Agra warehouse to leave at 07:00 IST with 60 units for Jaipur store",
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
      /^Carrying 100 thermal blankets to Lucknow city hospital, arriving /,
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
    expect(t.state).toBe("stuck at Agra warehouse");
    expect(t.note).toMatch(/^Waiting for the road to open at 11:00/);
  });
});
