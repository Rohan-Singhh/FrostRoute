import { describe, expect, it } from "vitest";
import type {
  Disruption,
  NetworkSnapshot,
} from "../../packages/contracts/src/index";
import {
  advanceTo,
  edgesInZone,
  orderRecovery,
  vehiclePositions,
} from "../../packages/engine/src/index";
import { loadFixture, recoveryContextFor } from "../../apps/api/src/fixtures";
import { firstChoice, onTimePlans } from "../../apps/web/src/policy";
import { dayPresets, fogWindow } from "../../apps/web/src/presets";
import { stopFor } from "../../apps/web/src/story";

/**
 * Fog ahead of a moving truck, on the default corridor: the day's preset
 * closes Etawah to Kannauj from 11:00 to 15:00, after Truck 1 has left Agra.
 * The story plays to 11:00 and the plans start where the truck really is.
 */

const fixture = loadFixture("winter-corridor")!;
const ctx = recoveryContextFor("winter-corridor")!;
const hhmm = (m: number) =>
  `${String(Math.floor(m / 60) + 5).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

/** The run as the page leaves it after Start the day: the preset's fog, clock at 05:00. */
function day(): NetworkSnapshot {
  const s = structuredClone(fixture.snapshot);
  const preset = dayPresets(s, 0, hhmm).find((p) => p.id === "moving")!;
  const [zoneId, pick] = Object.entries(preset.setup.picked)[0]!;
  const zone = s.fogZones.find((z) => z.id === zoneId)!;
  const w = fogWindow(pick, 0);
  const d: Disruption = {
    id: "00000000-0000-4000-8000-0000000000e1",
    kind: "fog",
    zoneId,
    edgeIds: edgesInZone(s, zone),
    injectedMinute: 0,
    ...w,
    effect: { type: "closure" },
    requestDigest: "0".repeat(64),
  };
  return { ...s, disruptions: [d] };
}

describe("fog ahead of a moving truck", () => {
  it("closes Etawah to Kannauj from 11:00 to 15:00", () => {
    const d = day().disruptions[0]!;
    expect(d.zoneId).toBe("FOG-ELK");
    expect([d.startMinute, d.endMinute]).toEqual([360, 600]);
  });

  it("plays the day to 11:00 and stops there for the decision", () => {
    const run = { receipts: [], snapshot: day(), settledMinute: 0 };
    expect(stopFor(run, 0)).toEqual({ kind: "decision", minute: 360 });
  });

  it("plans from where Truck 1 is at 11:00: on the road past Agra", () => {
    const s = advanceTo(day(), 360).snapshot;
    const p = vehiclePositions(s, 360).get("TRK-1")!;
    // Driving from Agra to Etawah, not yet in the fog.
    expect(p.edgeId).toBe("E-B-H");
    expect(p.shipmentId).toBe("SHP-1");
    const c = orderRecovery(s, "ORD-1", 360, ctx)!;
    const wait = c.options.find((o) => o.strategy === "wait")!;
    expect(wait.title).toContain("Etawah transfer hub");
    expect(wait.arrivals[0]!.minutesLate).toBe(154); // 2 h 34 min
    const first = onTimePlans(c)[0]!;
    expect(firstChoice(s, c, fixture.clockStartLabel).optionId).toBe(first.id);
    expect(first.title).toContain("Kanpur DC supplies Lucknow city hospital");
    expect(Math.round(first.totalPaise / 100)).toBe(25_835);
  });
});
