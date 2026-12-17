import type {
  Disruption,
  FogEffect,
  NetworkSnapshot,
} from "../../../packages/contracts/src/index";
import { eventLine } from "./events";

/**
 * The demo fog the fog form opens on. It is sent as an ordinary fog event;
 * what it does to the orders is worked out from the run's state.
 */
export const PRESET_FOG: {
  zoneId: string;
  effect: FogEffect;
  lastsMinutes: number;
} = {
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
  // Speed limits and breakdowns are not belts of fog: say what they are.
  if (d.zoneId === undefined) {
    return eventLine(s, d, (m) => at(m).replace(/ .*$/, ""));
  }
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
