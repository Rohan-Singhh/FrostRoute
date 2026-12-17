import type {
  NetworkSnapshot,
  Shipment,
  Strategy,
} from "../../../contracts/src/index";
import { routeTimeline, type Timeline } from "../movement";

/**
 * Where a recovery plan for a shipment can start. A truck cannot turn round
 * in the middle of a road, so a plan starts at the next node it reaches (after
 * finishing the road it is on, under the fog in force), at the node where it
 * is holding, or at its origin if it has not left.
 */
export interface TripStart {
  shipment: Shipment;
  nodeId: string;
  /** Simulation minute the plan takes over; fractional when a slowed road ends mid-minute. */
  minute: number;
  /** Roads of the original route still to drive from nodeId. */
  remaining: string[];
  /** Arrival on the remaining roads with no disruption: what every plan is measured against. */
  baselineEta: number;
  /** Metres on the remaining roads. */
  baselineMetres: number;
}

/** A route laid out from a node at a minute, under the snapshot's disruptions (or none). */
export function legFrom(
  s: NetworkSnapshot,
  x: Shipment,
  nodeId: string,
  minute: number,
  route: readonly string[],
  disrupted = true,
): Timeline {
  return routeTimeline(
    s,
    {
      id: x.id,
      route: [...route],
      originId: nodeId,
      destinationId: x.destinationId,
      departMinute: minute,
    },
    disrupted ? s.disruptions : [],
  );
}

export function routeMetres(
  s: NetworkSnapshot,
  route: readonly string[],
): number {
  const edges = new Map(s.roads.edges.map((e) => [e.id, e]));
  return route.reduce((sum, id) => sum + (edges.get(id)?.lengthMetres ?? 0), 0);
}

/** The start of any plan for a shipment at a minute, or null once it is delivered or on its last road. */
export function tripStart(
  s: NetworkSnapshot,
  shipmentId: string,
  minute: number,
): TripStart | null {
  const x = s.shipments.find((sh) => sh.id === shipmentId);
  if (!x || x.status === "delivered") return null;

  let nodeId = x.originId;
  let at = Math.max(x.departMinute, minute);
  let index = 0;
  if (x.status === "in-transit" && minute > x.departMinute) {
    const t = routeTimeline(s, x);
    if (minute >= t.arriveExact) return null;
    const hold = t.holds.find(
      (h) => h.startMinute <= minute && minute < h.endMinute,
    );
    if (hold) {
      nodeId = hold.nodeId;
      at = minute;
      index = t.legs.findIndex((l) => l.fromNode === hold.nodeId);
    } else {
      const i = t.legs.findIndex(
        (l) => l.startMinute <= minute && minute < l.endMinute,
      );
      const leg = t.legs[i];
      if (!leg) return null;
      if (leg.startMinute === minute) {
        nodeId = leg.fromNode;
        at = minute;
        index = i;
      } else {
        nodeId = leg.toNode;
        at = leg.endMinute;
        index = i + 1;
      }
    }
  }
  const remaining = x.route.slice(index);
  if (!remaining.length) return null;
  return {
    shipment: x,
    nodeId,
    minute: at,
    remaining,
    baselineEta: legFrom(s, x, nodeId, at, remaining, false).arriveMinute,
    baselineMetres: routeMetres(s, remaining),
  };
}

/** A way to finish a shipment's trip on the roads, before it is priced. */
export interface RoutePlan {
  id: string;
  strategy: Strategy;
  title: string;
  /** Roads from the start node to the destination. */
  route: string[];
  timeline: Timeline;
  warnings: string[];
}

/** A place or junction's name. */
export function nodeName(s: NetworkSnapshot, id: string): string {
  return (
    s.locations.find((l) => l.id === id)?.name ??
    s.roads.junctions.find((j) => j.id === id)?.name ??
    id
  );
}
