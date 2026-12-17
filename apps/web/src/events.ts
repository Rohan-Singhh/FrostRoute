import {
  BreakdownOpsSchema,
  WinterRulesSchema,
  type BreakdownCause,
  type Disruption,
  type NetworkSnapshot,
} from "../../../packages/contracts/src/index";
import {
  breakdownWindow,
  routeTimeline,
} from "../../../packages/engine/src/index";
import type { FogRequest } from "./panels/FogPanel";
import breakdownOps from "../../../data/scenarios/breakdown.json";
import winterRules from "../../../data/scenarios/winter-rules.json";

/**
 * The winter events a visitor can add, and how each is described on the
 * page. Repair times, speed limits and pile-up durations come from the same
 * data files the API uses, with their sources.
 */

export const BREAKDOWNS = BreakdownOpsSchema.parse(breakdownOps);
export const WINTER_RULES = WinterRulesSchema.parse(winterRules);

export interface SpeedLimitRequest {
  eventId: string;
  kind: "speed-limit";
  ruleId: string;
}
export interface BreakdownRequest {
  eventId: string;
  kind: "breakdown";
  vehicleId: string;
  nodeId: string;
  cause: BreakdownCause;
}
/** Any event the weather step sends, without the run's version. */
export type DayEvent = FogRequest | SpeedLimitRequest | BreakdownRequest;

export const CAUSES: BreakdownCause[] = ["tyre-burst", "battery", "engine"];

const nodeName = (s: NetworkSnapshot, id: string) =>
  s.locations.find((l) => l.id === id)?.name ??
  s.roads.junctions.find((j) => j.id === id)?.name.split(",")[0] ??
  id;

/**
 * Places still ahead of a truck on its current trip where it could break
 * down, with when it gets there: not its destination.
 */
export function breakdownPlaces(
  s: NetworkSnapshot,
  vehicleId: string,
  minute: number,
): { nodeId: string; name: string; minute: number }[] {
  const trip = s.shipments
    .filter((x) => x.vehicleId === vehicleId && x.status !== "delivered")
    .sort(
      (a, b) => a.departMinute - b.departMinute || a.id.localeCompare(b.id),
    )[0];
  if (!trip || trip.handoff || trip.collect) return [];
  let t;
  try {
    t = routeTimeline(s, trip);
  } catch {
    return [];
  }
  return t.legs
    .filter((l) => l.endMinute >= minute && l.toNode !== trip.destinationId)
    .map((l) => ({
      nodeId: l.toNode,
      name: nodeName(s, l.toNode),
      minute: Math.ceil(l.endMinute - 1e-6),
    }));
}

/** Trucks on a trip that could break down, by name. */
export function trucksOnTrips(s: NetworkSnapshot, minute: number) {
  return s.vehicles
    .filter((v) => breakdownPlaces(s, v.id, minute).length > 0)
    .map((v) => ({ id: v.id, name: v.name }));
}

/** The road a disruption covers, in plain words. */
function where(s: NetworkSnapshot, d: Disruption): string {
  if (d.zoneId !== undefined) {
    return s.fogZones.find((z) => z.id === d.zoneId)?.name ?? d.zoneId;
  }
  if (d.ruleId !== undefined) {
    return WINTER_RULES.rules.find((r) => r.id === d.ruleId)?.title ?? d.ruleId;
  }
  return "";
}

/**
 * One line naming an event and what it does, for banners and logs:
 * "Pile-up on Agra–Lucknow Expressway belt, Agra to Etawah: closed until 07:00".
 */
export function eventLine(
  s: NetworkSnapshot,
  d: Disruption,
  hhmm: (minute: number) => string,
): string {
  switch (d.kind) {
    case "breakdown": {
      const truck =
        s.vehicles.find((v) => v.id === d.vehicleId)?.name ?? d.vehicleId;
      const cause = d.cause ? BREAKDOWNS.causes[d.cause].label : "Breakdown";
      // When it really holds the truck: later than planned if it got there late.
      const w = breakdownWindow(s, d);
      return `${truck} broke down at ${nodeName(s, d.nodeId ?? "")} (${cause.toLowerCase()}): repaired by ${hhmm(Math.ceil((w?.endMinute ?? d.endMinute) - 1e-6))}`;
    }
    case "speed-limit":
      return `${where(s, d)}, in force today`;
    case "accident":
      return `Pile-up on ${where(s, d)}: closed until ${hhmm(d.endMinute)}`;
    case "fog":
      return `${where(s, d)}: ${d.effect.type === "closure" ? "closed" : "thick fog"} until ${hhmm(d.endMinute)}`;
  }
}

/** A short name for a kind of event, for badges. */
export const KIND_LABEL: Record<Disruption["kind"], string> = {
  fog: "Fog",
  accident: "Pile-up",
  "speed-limit": "Speed limit",
  breakdown: "Breakdown",
};
