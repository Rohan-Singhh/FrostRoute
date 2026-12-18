import { describe, expect, it } from "vitest";
import type { NetworkSnapshot } from "../../packages/contracts/src/index";
import { edgesInZone, orderImpacts } from "../../packages/engine/src/index";
import { loadFixture } from "../../apps/api/src/fixtures";
import { clockAt } from "../../apps/web/src/format";
import { PRESET_FOG } from "../../apps/web/src/fog";
import { orderLines, situation } from "../../apps/web/src/story";

const corridor = (): NetworkSnapshot =>
  structuredClone(loadFixture("winter-corridor")!.snapshot);
const at = (m: number) => clockAt(m, "05:00 IST");

function withPreset(s: NetworkSnapshot, minute: number): NetworkSnapshot {
  const zone = s.fogZones.find((z) => z.id === PRESET_FOG.zoneId)!;
  s.disruptions = [
    {
      id: "00000000-0000-4000-8000-000000000001",
      kind: "fog",
      zoneId: zone.id,
      edgeIds: edgesInZone(s, zone),
      injectedMinute: minute,
      startMinute: minute,
      endMinute: minute + PRESET_FOG.lastsMinutes,
      effect: PRESET_FOG.effect,
      requestDigest: "0".repeat(64),
    },
  ];
  return s;
}

describe("the situation line", () => {
  it("leads with the hard-deadline order and says it is on time, from state", () => {
    const s = corridor();
    const impacts = orderImpacts(s);
    const lines = orderLines(s, impacts);
    expect(lines[0]!.orderId).toBe("ORD-1");
    const i = impacts.find((x) => x.orderId === "ORD-1")!;
    const line = situation(lines[0], at);
    expect(line.tone).toBe("ok");
    expect(line.text).toBe(
      `On time: 100 cartons of thermal blankets for Lucknow city hospital arrive ${at(i.revisedEta)}, ` +
        `${i.deadlineMinute - i.revisedEta} min before the ${at(i.deadlineMinute)} hard deadline.`,
    );
  });

  it("names the fog and the minutes late once the preset fog threatens it", () => {
    const s = withPreset(corridor(), 60);
    const impacts = orderImpacts(s);
    const i = impacts.find((x) => x.orderId === "ORD-1")!;
    const line = situation(orderLines(s, impacts)[0], at);
    expect(line.tone).toBe("bad");
    expect(line.text).toBe(
      `Fog on the Yamuna Expressway belt, Jewar to Agra: 100 cartons of thermal blankets for ` +
        `Lucknow city hospital now arrive ${at(i.revisedEta)}, ${i.minutesLate} min past the ` +
        `${at(i.deadlineMinute)} hard deadline.`,
    );
  });

  it("puts the order most at risk first", () => {
    const s = withPreset(corridor(), 60);
    const lines = orderLines(s, orderImpacts(s));
    expect(lines.map((l) => [l.orderId, l.impact.status])).toEqual([
      ["ORD-1", "threatened"],
      ["ORD-2", "on-time"],
    ]);
    expect(lines[1]!.cause).toBeUndefined();
  });
});
