import { describe, expect, it } from "vitest";
import {
  dayPresets,
  defaultSetup,
  matchPreset,
  sameSetup,
  type DaySetup,
} from "../../apps/web/src/presets";
import { clockAt } from "../../apps/web/src/format";
import { loadFixture } from "../../apps/api/src/fixtures";

const fixture = loadFixture("winter-corridor")!;
const s = fixture.snapshot;
const hhmm = (m: number) =>
  clockAt(m, fixture.clockStartLabel).replace(/ .*$/, "");

describe("the ready-made days", () => {
  const presets = dayPresets(s, 0, hhmm);
  const byId = (id: string) => presets.find((p) => p.id === id)!;

  it("offers fog, a breakdown and a clear day, in that order", () => {
    expect(presets.map((p) => p.id)).toEqual(["fog", "breakdown", "clear"]);
    expect(presets.map((p) => p.title)).toEqual([
      "Fog closes the expressway",
      "A truck breaks down",
      "A clear day",
    ]);
  });

  it("opens on the fog day: Agra to Etawah closed for six hours", () => {
    expect(defaultSetup(s)).toEqual({
      picked: { "FOG-AGE": { how: "closed", hours: 6 } },
      rule: false,
      breakdown: null,
    });
    expect(matchPreset(presets, defaultSetup(s))).toBe("fog");
  });

  it("says the cargo, destination, deadline and what goes wrong", () => {
    for (const p of presets) {
      expect(p.text).toContain("100 cartons of thermal blankets");
      expect(p.text).toContain("Lucknow city hospital");
      expect(p.text).toContain("16:30");
    }
    expect(byId("fog").text).toContain("from 05:00 to 11:00");
    expect(byId("breakdown").text).toMatch(
      /^Truck 1, .* bursts a tyre at Jewar at 06:33 and stands for about 2 h 30 min until a mechanic fixes it\.$/,
    );
    expect(byId("clear").text).toMatch(/^No fog and no breakdowns/);
  });

  it("breaks down the hospital's truck with a tyre burst at Jewar", () => {
    const b = byId("breakdown").setup.breakdown!;
    expect(b.vehicleId).toBe("TRK-1");
    expect(b.cause).toBe("tyre-burst");
    const node =
      s.roads.junctions.find((j) => j.id === b.nodeId)?.name ??
      s.locations.find((l) => l.id === b.nodeId)?.name;
    expect(node).toMatch(/Jewar/);
    expect(byId("breakdown").setup.picked).toEqual({});
  });

  it("calls any other choice a custom day", () => {
    const custom: DaySetup = {
      ...defaultSetup(s),
      picked: { "FOG-AGE": { how: "thick", hours: 6 } },
    };
    expect(matchPreset(presets, custom)).toBeNull();
    expect(matchPreset(presets, { ...defaultSetup(s), rule: true })).toBeNull();
    expect(
      matchPreset(presets, { picked: {}, rule: false, breakdown: null }),
    ).toBe("clear");
    expect(sameSetup(byId("breakdown").setup, byId("clear").setup)).toBe(false);
  });

  it("starts the fog at the current minute later in the day", () => {
    const later = dayPresets(s, 120, hhmm);
    expect(later.find((p) => p.id === "fog")!.text).toContain(
      "from 07:00 to 13:00",
    );
  });

  it("promises nothing on time once the day already has trouble or the order is in", () => {
    const fogged = {
      ...s,
      disruptions: [
        {
          id: "D-1",
          kind: "fog",
          zoneId: "FOG-AGE",
          startMinute: 0,
          endMinute: 360,
          effect: { type: "closure" },
        },
      ],
    } as unknown as typeof s;
    const clear = dayPresets(fogged, 60, hhmm).find((p) => p.id === "clear")!;
    expect(clear.text).toBe(
      "Nothing more goes wrong: the day plays on as it is.",
    );
    const done = {
      ...s,
      shipments: s.shipments.map((x) =>
        x.orderId === "ORD-1" ? { ...x, status: "delivered" as const } : x,
      ),
    };
    const after = dayPresets(done, 700, hhmm);
    expect(after.map((p) => p.id)).toEqual(["fog", "clear"]);
    expect(after[0]!.text).not.toContain("due by");
    expect(after[1]!.text).not.toContain("deadline");
  });
});
