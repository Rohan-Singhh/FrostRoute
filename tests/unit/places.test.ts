import { describe, expect, it } from "vitest";
import type { NetworkSnapshot } from "../../packages/contracts/src/index";
import { advanceTo, orderImpacts } from "../../packages/engine/src/index";
import { loadFixture } from "../../apps/api/src/fixtures";
import { clockAt } from "../../apps/web/src/format";
import { placeDetails, truckRole } from "../../apps/web/src/places";

const corridor = (): NetworkSnapshot =>
  structuredClone(loadFixture("winter-corridor")!.snapshot);
const at = (m: number) => clockAt(m, "05:00 IST");
const details = (s: NetworkSnapshot, id: string) =>
  placeDetails(s, orderImpacts(s), id, at)!;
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
