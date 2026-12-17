import type {
  Disruption,
  FogEffect,
  NetworkSnapshot,
} from "../../../packages/contracts/src/index";

/**
 * The one-click demo fog. It is sent as an ordinary fog event; what it does
 * to the orders is worked out from the run's state, never written here.
 */
export const PRESET_FOG: {
  label: string;
  zoneId: string;
  effect: FogEffect;
  lastsMinutes: number;
} = {
  label: "Fog hits the Yamuna Expressway",
  zoneId: "FOG-YEW",
  effect: { type: "slowdown", speedPercent: 40 },
  lastsMinutes: 240,
};

/** "Yamuna Expressway belt: speed cut to 40%, 08:00–12:00 IST, 2 roads" */
export function describeFog(
  d: Disruption,
  s: NetworkSnapshot,
  at: (minute: number) => string,
): string {
  const zone = s.fogZones.find((z) => z.id === d.zoneId)?.name ?? d.zoneId;
  const effect =
    d.effect.type === "closure"
      ? "roads closed"
      : `speed cut to ${d.effect.speedPercent}%`;
  const roads = `${d.edgeIds.length} road${d.edgeIds.length === 1 ? "" : "s"}`;
  // "08:05–12:04 IST": the time zone once, after the end time.
  const start = at(d.startMinute).replace(/ .*$/, "");
  return `${zone}: ${effect}, ${start}–${at(d.endMinute)}, ${roads}`;
}
