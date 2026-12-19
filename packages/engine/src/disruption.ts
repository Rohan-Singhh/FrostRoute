import type {
  Disruption,
  FogZone,
  NetworkSnapshot,
  Order,
  RoadEdge,
} from "../../contracts/src/index";
import {
  breakdownWindow,
  pointAlong,
  routeTimeline,
  type Hold,
  type LngLat,
} from "./movement";

/**
 * Fog zones and what disruptions do to orders. Pure: no I/O, no clock.
 */

/** A road is in a zone when at least this share of its length lies inside. */
export const ZONE_COVERAGE = 1 / 3;
const SAMPLES = 64;

/** Even-odd test on a closed [lng, lat] ring. Planar: zones are small. */
export function pointInPolygon(p: LngLat, ring: LngLat[]): boolean {
  let inside = false;
  for (let i = 1; i < ring.length; i++) {
    const [x1, y1] = ring[i - 1]!;
    const [x2, y2] = ring[i]!;
    if (y1 > p[1] !== y2 > p[1]) {
      const x = x1 + ((p[1] - y1) * (x2 - x1)) / (y2 - y1);
      if (p[0] < x) inside = !inside;
    }
  }
  return inside;
}

/** Share of a road's length inside a ring, sampled at evenly spaced points. */
export function edgeCoverage(edge: RoadEdge, ring: LngLat[]): number {
  const points = edge.coordinates as LngLat[];
  let inside = 0;
  for (let i = 0; i < SAMPLES; i++) {
    if (pointInPolygon(pointAlong(points, (i + 0.5) / SAMPLES), ring)) {
      inside++;
    }
  }
  return inside / SAMPLES;
}

/** Roads a fog zone covers, in network order. */
export function edgesInZone(s: NetworkSnapshot, zone: FogZone): string[] {
  const ring = zone.polygon as LngLat[];
  return s.roads.edges
    .filter((e) => edgeCoverage(e, ring) >= ZONE_COVERAGE)
    .map((e) => e.id);
}

export type DisruptionPhase = "upcoming" | "active" | "ended";

export function disruptionPhase(
  d: Disruption,
  minute: number,
): DisruptionPhase {
  if (minute < d.startMinute) return "upcoming";
  return minute < d.endMinute ? "active" : "ended";
}

/**
 * When a disruption starts doing what it does: a breakdown when it really
 * holds its truck (later than planned if the truck got there late), anything
 * else at its own start.
 */
export function effectStart(s: NetworkSnapshot, d: Disruption): number {
  if (d.kind === "breakdown") {
    return breakdownWindow(s, d)?.startMinute ?? d.startMinute;
  }
  return d.startMinute;
}

/**
 * Has a breakdown happened by a minute? Yes from the minute it holds its
 * truck. A truck whose trip no longer stands at the place (it went another
 * way, or passed first) never breaks down there, so it never happens; the
 * one exception is a truck whose trip now ends there, because it broke down
 * there and its load went on without it.
 */
function happened(s: NetworkSnapshot, d: Disruption, minute: number): boolean {
  const w = breakdownWindow(s, d);
  if (w) return w.startMinute - 1e-6 <= minute;
  return (
    minute >= d.startMinute &&
    s.shipments.some(
      (y) =>
        y.vehicleId === d.vehicleId &&
        !y.handoff &&
        y.destinationId === d.nodeId,
    )
  );
}

/**
 * The run as a dispatcher knows it at a minute. Fog, pile-ups and speed
 * limits are forecast or announced, so they are known ahead. A breakdown is
 * not: it exists only from the minute it holds its truck, and never if the
 * truck no longer gets there. Everything shown or planned with uses this;
 * the run's own state, movement and settling keep every disruption, so the
 * truck still breaks down if it gets there. Returns the same snapshot when
 * nothing is hidden.
 */
export function knownAt(s: NetworkSnapshot, minute: number): NetworkSnapshot {
  const hidden = new Set(
    s.disruptions
      .filter((d) => d.kind === "breakdown" && !happened(s, d, minute))
      .map((d) => d.id),
  );
  if (!hidden.size) return s;
  return { ...s, disruptions: s.disruptions.filter((d) => !hidden.has(d.id)) };
}

/**
 * Breakdowns still to happen after a minute: in the run, not yet known, and
 * due later (one the truck no longer reaches may still be listed until its
 * planned minute; it never holds anything).
 */
export function breakdownsAhead(
  s: NetworkSnapshot,
  minute: number,
): Disruption[] {
  const known = knownAt(s, minute);
  return known === s
    ? []
    : s.disruptions.filter(
        (d) =>
          !known.disruptions.includes(d) && effectStart(s, d) - 1e-6 > minute,
      );
}

export interface ShipmentHold extends Hold {
  shipmentId: string;
  vehicleId: string;
}

export type ImpactStatus =
  | "on-time" // as planned, or delivered on time
  | "delayed" // later than planned, still within the deadline
  | "threatened" // will miss the deadline unless something changes
  | "late"; // delivered after the deadline

export interface OrderImpact {
  orderId: string;
  deadlineMinute: number;
  deadlineType: Order["deadlineType"];
  /** Arrival with no disruptions at all: the plan as dispatched. */
  originalEta: number;
  /** Arrival with every disruption known so far, or the delivery minute. */
  revisedEta: number;
  delayMinutes: number;
  minutesLate: number;
  delivered: boolean;
  status: ImpactStatus;
  disruptionIds: string[];
  holds: ShipmentHold[];
}

/**
 * Original against revised arrival for every order with shipments. An order
 * arrives when its last shipment does.
 */
export function orderImpacts(s: NetworkSnapshot): OrderImpact[] {
  const out: OrderImpact[] = [];
  for (const order of s.orders) {
    const shipments = s.shipments.filter((x) => x.orderId === order.id);
    if (!shipments.length) continue;
    let originalEta = 0;
    let revisedEta = 0;
    const ids = new Set<string>();
    const holds: ShipmentHold[] = [];
    for (const x of shipments) {
      originalEta = Math.max(originalEta, routeTimeline(s, x, []).arriveMinute);
      if (x.deliveredMinute !== undefined) {
        revisedEta = Math.max(revisedEta, x.deliveredMinute);
      } else {
        const t = routeTimeline(s, x);
        revisedEta = Math.max(revisedEta, t.arriveMinute);
        for (const h of t.holds) {
          holds.push({ ...h, shipmentId: x.id, vehicleId: x.vehicleId });
        }
      }
      // Kept after delivery too, so the record says why a delivery was late.
      for (const id of routeTimeline(s, x).disruptionIds) ids.add(id);
    }
    const delivered = shipments.every((x) => x.status === "delivered");
    const minutesLate = Math.max(0, revisedEta - order.deadlineMinute);
    const status: ImpactStatus =
      minutesLate > 0
        ? delivered
          ? "late"
          : "threatened"
        : revisedEta > originalEta && !delivered
          ? "delayed"
          : "on-time";
    out.push({
      orderId: order.id,
      deadlineMinute: order.deadlineMinute,
      deadlineType: order.deadlineType,
      originalEta,
      revisedEta,
      delayMinutes: Math.max(0, revisedEta - originalEta),
      minutesLate,
      delivered,
      status,
      disruptionIds: [...ids].sort(),
      holds,
    });
  }
  return out;
}
