import type { NetworkSnapshot } from "../../../../packages/contracts/src/index";
import {
  disruptionPhase,
  routeTimeline,
} from "../../../../packages/engine/src/index";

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
    raise(zones, d.zoneId, state);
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
