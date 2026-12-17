import type { NetworkSnapshot } from "../../../../packages/contracts/src/index";
import { routeTimeline } from "../../../../packages/engine/src/index";

/**
 * GeoJSON for the map, built from FrostRoute's own data. The base map tiles
 * are decoration: roads, routes and places stay readable if tiles fail.
 */

type Line = GeoJSON.Feature<GeoJSON.LineString, Record<string, string>>;

export const ROAD_COLOURS = {
  highway: "#475569",
  state: "#94a3b8",
  city: "#64748b",
} as const;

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
