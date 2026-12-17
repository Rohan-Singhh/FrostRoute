import type {
  NetworkSnapshot,
  RoadEdge,
  Shipment,
} from "../../contracts/src/index";

/**
 * Where vehicles are along their routes. Pure and deterministic: the same
 * snapshot and minute always give the same position and arrival time.
 */

export type LngLat = [number, number];

/** One edge as driven: oriented from the node the vehicle enters it at. */
export interface Leg {
  edge: RoadEdge;
  fromNode: string;
  toNode: string;
  /** Edge geometry in driving order. */
  coordinates: LngLat[];
  startMinute: number;
  endMinute: number;
}

export interface Timeline {
  legs: Leg[];
  departMinute: number;
  arriveMinute: number;
}

export class RouteError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RouteError";
  }
}

/** Coordinates of every road node: locations and junctions. */
export function nodePositions(s: NetworkSnapshot): Map<string, LngLat> {
  const out = new Map<string, LngLat>();
  for (const l of s.locations) out.set(l.id, [l.lng, l.lat]);
  for (const j of s.roads.junctions) out.set(j.id, [j.lng, j.lat]);
  return out;
}

/**
 * Orients each edge of a route and lays it out in time. Throws RouteError
 * if the edges do not form a connected path from origin to destination.
 */
export function routeTimeline(
  s: NetworkSnapshot,
  shipment: Pick<
    Shipment,
    "id" | "route" | "originId" | "destinationId" | "departMinute"
  >,
): Timeline {
  const edges = new Map(s.roads.edges.map((e) => [e.id, e]));
  const legs: Leg[] = [];
  let at = shipment.originId;
  let minute = shipment.departMinute;
  for (const edgeId of shipment.route) {
    const edge = edges.get(edgeId);
    if (!edge) {
      throw new RouteError(`${shipment.id}: unknown road ${edgeId}`);
    }
    let forward: boolean;
    if (edge.from === at) forward = true;
    else if (edge.to === at) forward = false;
    else {
      throw new RouteError(
        `${shipment.id}: road ${edgeId} does not start at ${at}`,
      );
    }
    const toNode = forward ? edge.to : edge.from;
    const coordinates = (
      forward ? edge.coordinates : [...edge.coordinates].reverse()
    ) as LngLat[];
    legs.push({
      edge,
      fromNode: at,
      toNode,
      coordinates,
      startMinute: minute,
      endMinute: minute + edge.travelMinutes,
    });
    minute += edge.travelMinutes;
    at = toNode;
  }
  if (at !== shipment.destinationId) {
    throw new RouteError(
      `${shipment.id}: route ends at ${at}, not ${shipment.destinationId}`,
    );
  }
  return {
    legs,
    departMinute: shipment.departMinute,
    arriveMinute: minute,
  };
}

const EARTH_RADIUS_M = 6_371_008.8;

/** Great-circle distance in metres. */
export function haversineMetres(a: LngLat, b: LngLat): number {
  const r = Math.PI / 180;
  const dLat = (b[1] - a[1]) * r;
  const dLng = (b[0] - a[0]) * r;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a[1] * r) * Math.cos(b[1] * r) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(h));
}

export function polylineMetres(points: LngLat[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    total += haversineMetres(points[i - 1]!, points[i]!);
  }
  return total;
}

/** The point a fraction (0..1) of the way along a polyline, by distance. */
export function pointAlong(points: LngLat[], fraction: number): LngLat {
  const first = points[0]!;
  const last = points[points.length - 1]!;
  if (fraction <= 0) return first;
  if (fraction >= 1) return last;
  const target = polylineMetres(points) * fraction;
  let walked = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const step = haversineMetres(a, b);
    if (walked + step >= target && step > 0) {
      const t = (target - walked) / step;
      return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    }
    walked += step;
  }
  return last;
}

export interface Position {
  lngLat: LngLat;
  /** The leg being driven, or null before departure and after arrival. */
  leg: Leg | null;
  /** 0..1 along the current leg. */
  progress: number;
}

/** Position on a timeline at a (possibly fractional) simulation minute. */
export function positionAt(timeline: Timeline, minute: number): Position {
  const first = timeline.legs[0]!;
  const last = timeline.legs[timeline.legs.length - 1]!;
  if (minute <= timeline.departMinute) {
    return { lngLat: first.coordinates[0]!, leg: null, progress: 0 };
  }
  if (minute >= timeline.arriveMinute) {
    return {
      lngLat: last.coordinates[last.coordinates.length - 1]!,
      leg: null,
      progress: 1,
    };
  }
  const leg = timeline.legs.find((l) => minute < l.endMinute) ?? last;
  const progress =
    (minute - leg.startMinute) / (leg.endMinute - leg.startMinute);
  return { lngLat: pointAlong(leg.coordinates, progress), leg, progress };
}

export interface VehiclePosition {
  lngLat: LngLat;
  /** The shipment it is driving, if moving. */
  shipmentId: string | null;
  /** Road being driven, if moving. */
  edgeId: string | null;
  /** Where it is or was last. */
  atNode: string;
  /** Arrival minute of the current trip, if moving. */
  arriveMinute: number | null;
}

/**
 * Where each vehicle is at a minute, from the snapshot as settled. A vehicle
 * follows its earliest undelivered shipment; with none it is parked.
 */
export function vehiclePositions(
  s: NetworkSnapshot,
  minute: number,
): Map<string, VehiclePosition> {
  const nodes = nodePositions(s);
  const out = new Map<string, VehiclePosition>();
  for (const v of s.vehicles) {
    const trip = s.shipments
      .filter((x) => x.vehicleId === v.id && x.status !== "delivered")
      .sort(
        (a, b) => a.departMinute - b.departMinute || a.id.localeCompare(b.id),
      )[0];
    if (!trip) {
      out.set(v.id, {
        lngLat: nodes.get(v.locationId) ?? [0, 0],
        shipmentId: null,
        edgeId: null,
        atNode: v.locationId,
        arriveMinute: null,
      });
      continue;
    }
    const timeline = routeTimeline(s, trip);
    const p = positionAt(timeline, minute);
    const moving =
      minute > timeline.departMinute && minute < timeline.arriveMinute;
    out.set(v.id, {
      lngLat: p.lngLat,
      shipmentId: moving ? trip.id : null,
      edgeId: p.leg?.edge.id ?? null,
      atNode:
        minute >= timeline.arriveMinute
          ? trip.destinationId
          : (p.leg?.fromNode ?? trip.originId),
      arriveMinute: moving ? timeline.arriveMinute : null,
    });
  }
  return out;
}
