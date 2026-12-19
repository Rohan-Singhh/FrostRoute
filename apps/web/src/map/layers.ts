import type {
  Disruption,
  NetworkSnapshot,
  PlanStop,
  RecoveryOption,
} from "../../../../packages/contracts/src/index";
import {
  disruptionPhase,
  routeTimeline,
} from "../../../../packages/engine/src/index";
import { eventLabel, type EventPhase } from "../events";

/**
 * GeoJSON for the map, built from FrostRoute's own data. The base map tiles
 * are decoration: roads, routes and places stay readable if tiles fail.
 */

type Line = GeoJSON.Feature<GeoJSON.LineString, Record<string, string>>;

export const ROAD_COLOURS = {
  expressway: "#1e293b",
  highway: "#475569",
  state: "#94a3b8",
  city: "#64748b",
} as const;

/** "Roads: OpenStreetMap data routed by OSRM, captured 2026-12-17" */
export function roadSourceLabel(s: NetworkSnapshot): string {
  const r = s.roads;
  if (!r.capturedOn) return `${r.source.split(".")[0]}.`;
  return `Roads: © OpenStreetMap contributors, routed by OSRM on ${r.capturedOn}. Times are estimates.`;
}

export function roadFeatures(s: NetworkSnapshot): GeoJSON.FeatureCollection {
  return {
    type: "FeatureCollection",
    features: s.roads.edges.map((e): Line => ({
      type: "Feature",
      properties: { id: e.id, name: e.name, kind: e.kind },
      geometry: { type: "LineString", coordinates: e.coordinates },
    })),
  };
}

/** The roads each planned or moving shipment will drive, for highlighting. */
export function routeFeatures(s: NetworkSnapshot): GeoJSON.FeatureCollection {
  const features: Line[] = [];
  for (const x of s.shipments) {
    if (x.status === "delivered") continue;
    for (const leg of routeTimeline(s, x).legs) {
      features.push({
        type: "Feature",
        properties: { shipmentId: x.id, status: x.status },
        geometry: { type: "LineString", coordinates: leg.coordinates },
      });
    }
  }
  return { type: "FeatureCollection", features };
}

/** A shipment's roads after it reaches a node, or none if its route never does. */
function roadsAfter(
  s: NetworkSnapshot,
  shipmentId: string,
  nodeId: string,
): string[] {
  const x = s.shipments.find((sh) => sh.id === shipmentId);
  if (!x) return [];
  const edges = new Map(s.roads.edges.map((e) => [e.id, e]));
  let at = x.originId;
  for (let i = 0; i <= x.route.length; i++) {
    if (at === nodeId) return x.route.slice(i);
    const e = edges.get(x.route[i] ?? "");
    if (!e) return [];
    at = e.from === at ? e.to : e.from;
  }
  return [];
}

/**
 * A plan drawn over the map for preview, from its changes alone: the roads
 * it would add ("new"), the planned roads it would leave ("dropped"), and the
 * places where a truck's stops change. Built on demand from the snapshot and
 * the option; nothing is written back, so the committed routes stay as they
 * are until a plan is approved.
 */
export function planFeatures(
  s: NetworkSnapshot,
  option: RecoveryOption,
  stops: PlanStop[],
): GeoJSON.FeatureCollection {
  const edges = new Map(s.roads.edges.map((e) => [e.id, e]));
  const features: GeoJSON.Feature[] = [];
  const line = (id: string, role: "new" | "dropped", vehicleId: string) => {
    const e = edges.get(id);
    if (!e) return;
    features.push({
      type: "Feature",
      properties: { role, vehicleId, roadId: id },
      geometry: { type: "LineString", coordinates: e.coordinates },
    });
  };
  for (const r of option.changes.reroutes) {
    const added = new Set(r.route);
    for (const id of roadsAfter(s, r.shipmentId, r.fromNodeId)) {
      if (!added.has(id)) line(id, "dropped", r.vehicleId);
    }
    for (const id of r.route) line(id, "new", r.vehicleId);
  }
  for (const n of option.changes.newShipments) {
    for (const id of n.route) line(id, "new", n.vehicleId);
  }
  const point = (id: string) =>
    s.locations.find((l) => l.id === id) ??
    s.roads.junctions.find((j) => j.id === id);
  for (const stop of stops) {
    const p = point(stop.nodeId);
    if (!p) continue;
    features.push({
      type: "Feature",
      properties: { role: "stop", action: stop.action, nodeId: stop.nodeId },
      geometry: { type: "Point", coordinates: [p.lng, p.lat] },
    });
  }
  return { type: "FeatureCollection", features };
}

/** "closure" outranks "slowdown"; "active" outranks "upcoming". */
type FogState = "closure" | "slowdown" | "upcoming" | "none";
const RANK: Record<FogState, number> = {
  closure: 3,
  slowdown: 2,
  upcoming: 1,
  none: 0,
};

/** The strongest fog state per zone and per road at a minute. Ended fog shows as none. */
function fogStates(s: NetworkSnapshot, minute: number) {
  const zones = new Map<string, FogState>();
  const roads = new Map<string, FogState>();
  const raise = (m: Map<string, FogState>, id: string, state: FogState) => {
    if (RANK[state] > RANK[m.get(id) ?? "none"]) m.set(id, state);
  };
  for (const d of s.disruptions) {
    const phase = disruptionPhase(d, minute);
    if (phase === "ended") continue;
    const state: FogState =
      phase === "upcoming"
        ? "upcoming"
        : d.effect.type === "closure"
          ? "closure"
          : "slowdown";
    if (d.zoneId !== undefined) raise(zones, d.zoneId, state);
    for (const e of d.edgeIds) raise(roads, e, state);
  }
  return { zones, roads };
}

/** Every fog zone, with the strongest fog in it now. */
export function fogZoneFeatures(
  s: NetworkSnapshot,
  minute: number,
): GeoJSON.FeatureCollection {
  const { zones } = fogStates(s, minute);
  return {
    type: "FeatureCollection",
    features: s.fogZones.map(
      (z): GeoJSON.Feature<GeoJSON.Polygon, Record<string, string>> => ({
        type: "Feature",
        properties: {
          id: z.id,
          name: z.name,
          state: zones.get(z.id) ?? "none",
        },
        geometry: { type: "Polygon", coordinates: [z.polygon] },
      }),
    ),
  };
}

/** Roads under active or upcoming fog. */
export function fogRoadFeatures(
  s: NetworkSnapshot,
  minute: number,
): GeoJSON.FeatureCollection {
  const { roads } = fogStates(s, minute);
  return {
    type: "FeatureCollection",
    features: s.roads.edges
      .filter((e) => roads.has(e.id))
      .map((e): Line => ({
        type: "Feature",
        properties: { id: e.id, state: roads.get(e.id)! },
        geometry: { type: "LineString", coordinates: e.coordinates },
      })),
  };
}

/** Changes when any zone or road changes fog state, so layers refresh only then. */
export function fogKey(s: NetworkSnapshot, minute: number): string {
  const { zones, roads } = fogStates(s, minute);
  return JSON.stringify([[...zones], [...roads]]);
}

/** One event's label on the map: what it is now, where, and its colour. */
export interface EventMapLabel {
  id: string;
  lngLat: [number, number];
  /** "Closed by fog until 11:00", "Truck 1 stopped: tyre burst, until 08:33" */
  text: string;
  phase: EventPhase;
  /** red: closed or stopped; amber: slowed; slate: expected; green: over. */
  tone: "red" | "amber" | "slate" | "green";
}

/** The point an event's label sits on: its place, or the middle of its roads. */
function eventPoint(
  s: NetworkSnapshot,
  d: Disruption,
): [number, number] | null {
  if (d.kind === "breakdown") {
    const p =
      s.locations.find((l) => l.id === d.nodeId) ??
      s.roads.junctions.find((j) => j.id === d.nodeId);
    return p ? [p.lng, p.lat] : null;
  }
  const edges = d.edgeIds
    .map((id) => s.roads.edges.find((e) => e.id === id))
    .filter((e) => e !== undefined);
  const mid = edges[Math.floor((edges.length - 1) / 2)];
  if (!mid) return null;
  const point = mid.coordinates[Math.floor(mid.coordinates.length / 2)]!;
  return [point[0], point[1]];
}

/**
 * A label for every event, worded by its kind, strength and phase at the
 * minute: "Fog closes the road at 05:00" before, "Closed by fog until 11:00"
 * during, "Reopened at 11:00" after.
 */
export function eventMapLabels(
  s: NetworkSnapshot,
  minute: number,
  hhmm: (minute: number) => string,
): EventMapLabel[] {
  return s.disruptions.flatMap((d) => {
    const lngLat = eventPoint(s, d);
    if (!lngLat) return [];
    const label = eventLabel(s, d, minute, hhmm);
    const tone: EventMapLabel["tone"] =
      label.phase === "expected"
        ? "slate"
        : label.phase === "over"
          ? "green"
          : d.effect.type === "closure"
            ? "red"
            : "amber";
    return [{ id: d.id, lngLat, text: label.tag, phase: label.phase, tone }];
  });
}

/** [[west, south], [east, north]] around every road. */
export function networkBounds(
  s: NetworkSnapshot,
): [[number, number], [number, number]] {
  const points = s.roads.edges.flatMap((e) => e.coordinates);
  const lngs = points.map((p) => p[0]);
  const lats = points.map((p) => p[1]);
  return [
    [Math.min(...lngs), Math.min(...lats)],
    [Math.max(...lngs), Math.max(...lats)],
  ];
}
