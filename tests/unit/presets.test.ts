import { describe, expect, it } from "vitest";
import {
  DEFAULT_FIXTURE,
  HANDOVER_FIXTURE,
  dayPresets,
  defaultSetup,
  fixtureSnapshot,
  fogWindow,
  handoverPreset,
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

  it("offers fog, fog ahead of the moving truck, a breakdown and a clear day, in that order", () => {
    expect(presets.map((p) => p.id)).toEqual([
      "fog",
      "moving",
      "breakdown",
      "clear",
    ]);
    expect(presets.map((p) => p.title)).toEqual([
      "Fog closes the expressway",
      "Fog ahead of a moving truck",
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
    expect(byId("moving").text).toBe(
      "Truck 1 is already on the road with 100 cartons of thermal blankets for Lucknow city hospital, due by 16:30, when fog closes the Agra–Lucknow Expressway between Etawah and Kannauj from 11:00 to 15:00.",
    );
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

  it("closes Etawah to Kannauj from 11:00 to 15:00, whenever the day is set", () => {
    const pick = byId("moving").setup.picked["FOG-ELK"]!;
    expect(pick).toEqual({ how: "closed", hours: 4, from: 360 });
    expect(fogWindow(pick, 0)).toEqual({ startMinute: 360, endMinute: 600 });
    expect(fogWindow(pick, 120)).toEqual({ startMinute: 360, endMinute: 600 });
    // A pick without a start begins now.
    expect(fogWindow({ how: "closed", hours: 6 }, 120)).toEqual({
      startMinute: 120,
      endMinute: 480,
    });
    // The same belt closed from now is another day.
    expect(
      sameSetup(byId("moving").setup, {
        ...byId("moving").setup,
        picked: { "FOG-ELK": { how: "closed", hours: 4 } },
      }),
    ).toBe(false);
  });

  it("drops the moving-truck day once 11:00 has passed or the truck is past the belt", () => {
    expect(dayPresets(s, 300, hhmm).map((p) => p.id)).toContain("moving");
    expect(dayPresets(s, 361, hhmm).map((p) => p.id)).not.toContain("moving");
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

describe("the handover day", () => {
  const variant = loadFixture(HANDOVER_FIXTURE)!.snapshot;
  const handover = handoverPreset(variant, hhmm)!;

  it("comes before the clear day when the variant network is given", () => {
    expect(dayPresets(s, 0, hhmm, variant).map((p) => p.id)).toEqual([
      "fog",
      "moving",
      "breakdown",
      "handover",
      "clear",
    ]);
    expect(handover.title).toBe("A passing truck can help");
  });

  it("breaks Truck 1 down at the Etawah hub just before Truck 4 passes", () => {
    expect(handover.text).toBe(
      "On another plan for the day, Truck 1 takes 100 cartons of thermal blankets from Agra warehouse to Lucknow city hospital by 16:30, and Truck 4 leaves Agra warehouse at 05:30 for Kanpur DC. Truck 1 has an engine failure at Etawah transfer hub at 07:29 and stands for about 8 h; Truck 4 passes there at 07:59.",
    );
    expect(handover.setup).toEqual({
      picked: {},
      rule: false,
      breakdown: { vehicleId: "TRK-1", cause: "engine", nodeId: "HUB-H" },
      fixture: HANDOVER_FIXTURE,
    });
  });

  it("is a different day from the same breakdown on the default network", () => {
    const same: DaySetup = { ...handover.setup };
    delete same.fixture;
    expect(sameSetup(handover.setup, same)).toBe(false);
    const presets = dayPresets(s, 0, hhmm, variant);
    expect(matchPreset(presets, handover.setup)).toBe("handover");
    expect(matchPreset(presets, same)).toBeNull();
  });

  it("is not offered on the default network, where no truck passes the hub", () => {
    expect(handoverPreset(s, hhmm)).toBeNull();
  });

  it("shows the page each network exactly as a run starts from it", () => {
    for (const id of [DEFAULT_FIXTURE, HANDOVER_FIXTURE]) {
      expect(fixtureSnapshot(id)).toEqual(loadFixture(id)!.snapshot);
    }
    expect(fixtureSnapshot("constructor")).toBeNull();
  });
});
