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
      return `${where(s, d)}: ${d.effect.type === "closure" ? "closed" : fogShort(d.effect.speedPercent).toLowerCase()} until ${hhmm(d.endMinute)}`;
  }
}

/** A short name for a kind of event, for badges. */
export const KIND_LABEL: Record<Disruption["kind"], string> = {
  fog: "Fog",
  accident: "Pile-up",
  "speed-limit": "Speed limit",
  breakdown: "Breakdown",
};

/** Where an event is in its life at a minute. */
export type EventPhase = "expected" | "active" | "over";

/**
 * Before, during or after: a breakdown by when it really holds its truck
 * (it may get there late), everything else by its own window. Fog, pile-ups
 * and limits can be "expected"; a breakdown is never shown before it
 * happens (see knownAt).
 */
export function eventPhase(
  s: NetworkSnapshot,
  d: Disruption,
  minute: number,
): EventPhase {
  const w =
    d.kind === "breakdown"
      ? (breakdownWindow(s, d) ?? {
          startMinute: d.startMinute,
          endMinute: d.endMinute,
        })
      : { startMinute: d.startMinute, endMinute: d.endMinute };
  if (minute < w.startMinute) return "expected";
  return minute < w.endMinute ? "active" : "over";
}

/** The strength of a slowdown in words: "Thick fog (trucks at 40%)". */
export function slowdownWords(speedPercent: number): string {
  const kind =
    speedPercent <= 25
      ? "Very thick fog"
      : speedPercent <= 40
        ? "Thick fog"
        : speedPercent <= 60
          ? "Light fog"
          : "Mist";
  return `${kind} (trucks at ${speedPercent}% speed)`;
}

/** The same in fewer words, for badges and the map: "Thick fog (40%)". */
export function fogShort(speedPercent: number): string {
  return slowdownWords(speedPercent).replace(
    / \(trucks at (\d+)% speed\)$/,
    " ($1%)",
  );
}

/** "Speed limit 50 km/h", or the rule's title when the rule is unknown. */
function limitWords(s: NetworkSnapshot, d: Disruption): string {
  const rule = WINTER_RULES.rules.find((r) => r.id === d.ruleId);
  return rule ? `Speed limit ${rule.limitKmh} km/h` : where(s, d);
}

/**
 * What slows a truck, from the events slowing it: "Slowed by fog",
 * "Slowed by the speed limit", "Slowed by fog and the speed limit".
 */
export function slowedBy(events: readonly Disruption[]): string {
  const fog = events.some((d) => d.kind === "fog");
  const limit = events.some((d) => d.kind === "speed-limit");
  return fog && limit
    ? "Slowed by fog and the speed limit"
    : limit
      ? "Slowed by the speed limit"
      : fog
        ? "Slowed by fog"
        : "Slowed down";
}

export interface EventLabel {
  phase: EventPhase;
  /** A few words for badges and the KPI strip: "Closed by fog". */
  short: string;
  /** One sentence for banners and logs. */
  line: string;
  /**
   * A few words with the time, for map labels and lists:
   * "Truck 1 stopped: tyre burst, until 08:33", "Closed by fog until 11:00",
   * "Reopened at 11:00".
   */
  tag: string;
}

/**
 * Every event in words that match its kind, strength and phase. The one
 * place the page describes what happened, so labels never contradict the
 * run: a breakdown is never "fog", light fog is never "thick", and a road
 * that has reopened is never "closed".
 */
export function eventLabel(
  s: NetworkSnapshot,
  d: Disruption,
  minute: number,
  hhmm: (minute: number) => string,
): EventLabel {
  const phase = eventPhase(s, d, minute);
  const at = (m: number) => hhmm(Math.ceil(m - 1e-6));
  switch (d.kind) {
    case "breakdown": {
      const truck =
        s.vehicles.find((v) => v.id === d.vehicleId)?.name ?? d.vehicleId;
      const place = nodeName(s, d.nodeId ?? "");
      const cause = d.cause
        ? BREAKDOWNS.causes[d.cause].label.toLowerCase()
        : "breakdown";
      const w = breakdownWindow(s, d) ?? {
        startMinute: d.startMinute,
        endMinute: d.endMinute,
      };
      // Nobody can see a breakdown coming: the page never holds one before
      // it happens (knownAt). Asked anyway, it says nothing about it.
      return phase === "expected"
        ? {
            phase,
            short: "On the road",
            line: `${truck} is on the road`,
            tag: `${truck} on the road`,
          }
        : phase === "active"
          ? {
              phase,
              short: `Stopped: ${cause}`,
              line: `${truck} stopped at ${place}: ${cause}. Repaired by ${at(w.endMinute)}`,
              tag: `${truck} stopped: ${cause}, until ${at(w.endMinute)}`,
            }
          : {
              phase,
              short: "Repaired",
              line: `${truck} was repaired at ${place} at ${at(w.endMinute)}`,
              tag: `Repaired at ${at(w.endMinute)}`,
            };
    }
    case "speed-limit": {
      const rule = WINTER_RULES.rules.find((r) => r.id === d.ruleId);
      const what = rule
        ? `Trucks limited to ${rule.limitKmh} km/h on the ${rule.title.split(":")[0]}`
        : where(s, d);
      const limit = limitWords(s, d);
      return phase === "expected"
        ? {
            phase,
            short: "Speed limit ahead",
            line: `${what} from ${at(d.startMinute)}`,
            tag: `${limit} from ${at(d.startMinute)}`,
          }
        : phase === "active"
          ? { phase, short: limit, line: what, tag: limit }
          : {
              phase,
              short: "Limit over",
              line: `${what} until ${at(d.endMinute)}`,
              tag: `${limit} lifted at ${at(d.endMinute)}`,
            };
    }
    case "accident": {
      const road = where(s, d);
      return phase === "expected"
        ? {
            phase,
            short: "Pile-up ahead",
            line: `A pile-up closes ${road} at ${at(d.startMinute)}`,
            tag: `Pile-up expected, ${at(d.startMinute)}`,
          }
        : phase === "active"
          ? {
              phase,
              short: "Closed by a pile-up",
              line: `${road} closed by a pile-up until ${at(d.endMinute)}`,
              tag: `Closed by a pile-up until ${at(d.endMinute)}`,
            }
          : {
              phase,
              short: "Reopened",
              line: `${road} reopened after the pile-up at ${at(d.endMinute)}`,
              tag: `Reopened at ${at(d.endMinute)}`,
            };
    }
    case "fog": {
      const road = where(s, d);
      if (d.effect.type === "closure") {
        return phase === "expected"
          ? {
              phase,
              short: "Fog ahead",
              line: `Fog closes ${road} at ${at(d.startMinute)}`,
              tag: `Fog closes the road at ${at(d.startMinute)}`,
            }
          : phase === "active"
            ? {
                phase,
                short: "Closed by fog",
                line: `${road} closed by fog until ${at(d.endMinute)}`,
                tag: `Closed by fog until ${at(d.endMinute)}`,
              }
            : {
                phase,
                short: "Reopened",
                line: `${road} reopened at ${at(d.endMinute)}`,
                tag: `Reopened at ${at(d.endMinute)}`,
              };
      }
      const fog = slowdownWords(d.effect.speedPercent);
      const few = fogShort(d.effect.speedPercent);
      return phase === "expected"
        ? {
            phase,
            short: "Fog ahead",
            line: `${fog} on ${road} from ${at(d.startMinute)}`,
            tag: `${few} from ${at(d.startMinute)}`,
          }
        : phase === "active"
          ? {
              phase,
              short: few,
              line: `${fog} on ${road} until ${at(d.endMinute)}`,
              tag: `${few} until ${at(d.endMinute)}`,
            }
          : {
              phase,
              short: "Fog cleared",
              line: `Fog cleared on ${road} at ${at(d.endMinute)}`,
              tag: `Fog cleared at ${at(d.endMinute)}`,
            };
    }
  }
}

/**
 * Why a truck is not moving, from what holds it: "Stopped: tyre burst",
 * "Stopped: road closed by fog ahead", "Loading cartons".
 */
export function stopReason(
  s: NetworkSnapshot,
  disruptionId: string | null,
  collecting: boolean,
): string {
  const d = s.disruptions.find((x) => x.id === disruptionId);
  if (!d)
    return collecting ? "Loading cartons" : "Waiting for its plan to start";
  if (d.kind === "breakdown") {
    return `Stopped: ${d.cause ? BREAKDOWNS.causes[d.cause].label.toLowerCase() : "breakdown"}`;
  }
  if (d.kind === "accident") return "Stopped: road closed by a pile-up ahead";
  return "Stopped: road closed by fog ahead";
}
