import type {
  NetworkSnapshot,
  OptionArrival,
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
      vehicleId: x.vehicleId,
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

/**
 * The other loads riding on the same trip as a shipment: undelivered
 * shipments on the same truck with the same origin, departure, roads and
 * holds. They move as one, so a plan that changes the truck's roads must
 * change theirs too, and a plan may not divert one load of a shared truck.
 * (The demo corridor carries one load per truck; larger fixtures may not.)
 */
export function tripMates(s: NetworkSnapshot, x: Shipment): Shipment[] {
  if (x.handoff) return [];
  const key = (y: Shipment) =>
    JSON.stringify([
      y.status,
      y.originId,
      y.departMinute,
      y.route,
      y.notBefore ?? [],
    ]);
  const mine = key(x);
  return s.shipments.filter(
    (y) =>
      y.id !== x.id &&
      y.vehicleId === x.vehicleId &&
      y.status !== "delivered" &&
      !y.handoff &&
      key(y) === mine,
  );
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

/**
 * An order's arrival if this shipment arrives at `eta`: the order arrives
 * with its last shipment, and its other shipments keep their current ETAs.
 */
export function orderArrival(
  s: NetworkSnapshot,
  start: TripStart,
  eta: number,
): OptionArrival {
  const x = start.shipment;
  const order = s.orders.find((o) => o.id === x.orderId)!;
  const others = s.shipments
    .filter((o) => o.orderId === order.id && o.id !== x.id)
    .map((o) => o.deliveredMinute ?? routeTimeline(s, o).arriveMinute);
  const rest = Math.max(0, ...others);
  const arrives = Math.max(eta, rest);
  const planned = Math.max(start.baselineEta, rest);
  return {
    orderId: order.id,
    plannedEta: planned,
    eta: arrives,
    minutesLate: Math.max(0, arrives - order.deadlineMinute),
    plannedMinutesLate: Math.max(0, planned - order.deadlineMinute),
  };
}

/** The quickest road route to a node, by undisrupted travel time. */
export interface FastRoute {
  route: string[];
  minutes: number;
  metres: number;
}

/**
 * Quickest routes from a node to every node it can reach, by undisrupted
 * travel time (Dijkstra), avoiding the given roads and never passing through
 * a customer's site. Ties go to the route whose road IDs sort first, so the
 * result is deterministic.
 */
export function fastestRoutes(
  s: NetworkSnapshot,
  from: string,
  avoid: ReadonlySet<string> = new Set(),
): Map<string, FastRoute> {
  const customers = new Set(
    s.locations.filter((l) => l.kind === "customer").map((l) => l.id),
  );
  const edges = [...s.roads.edges]
    .filter((e) => !avoid.has(e.id))
    .sort((a, b) => a.id.localeCompare(b.id));
  const best = new Map<string, FastRoute>([
    [from, { route: [], minutes: 0, metres: 0 }],
  ]);
  const done = new Set<string>();
  const better = (a: FastRoute, b: FastRoute | undefined) =>
    !b ||
    a.minutes < b.minutes ||
    (a.minutes === b.minutes && a.route.join(",") < b.route.join(","));
  for (;;) {
    let node: string | null = null;
    for (const [id, r] of best) {
      if (done.has(id)) continue;
      if (node === null || better(r, best.get(node))) node = id;
    }
    if (node === null) break;
    done.add(node);
    // A route may end at a customer but not pass through one.
    if (node !== from && customers.has(node)) continue;
    const here = best.get(node)!;
    for (const e of edges) {
      const next = e.from === node ? e.to : e.to === node ? e.from : null;
      if (!next || done.has(next)) continue;
      const candidate = {
        route: [...here.route, e.id],
        minutes: here.minutes + e.travelMinutes,
        metres: here.metres + e.lengthMetres,
      };
      if (better(candidate, best.get(next))) best.set(next, candidate);
    }
  }
  return best;
}
