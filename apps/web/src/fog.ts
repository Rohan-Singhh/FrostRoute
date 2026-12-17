import type {
  Disruption,
  NetworkSnapshot,
} from "../../../packages/contracts/src/index";

/** "Karnal–Panipat belt: speed cut to 40%, 08:00–12:00 IST, 3 roads" */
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
