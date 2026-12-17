import { useEffect, useRef, useState } from "react";
import {
  Map as MapLibreMap,
  Marker,
  NavigationControl,
  setWorkerUrl,
  type GeoJSONSource,
} from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
// MapLibre finds its worker next to its own module at runtime, a path Vite
// cannot see once the library is bundled. Emit the worker as an asset instead.
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";

setWorkerUrl(workerUrl);
import type {
  NetworkSnapshot,
  PlanStop,
  RecoveryOption,
} from "../../../../packages/contracts/src/index";
import {
  vehiclePositions,
  type OrderImpact,
} from "../../../../packages/engine/src/index";
import { clockAt } from "../format";
import { minuteNow, type Synced } from "../live";
import { placeDetails, truckRole } from "../places";
import {
  ROAD_COLOURS,
  roadSourceLabel,
  fogKey,
  fogRoadFeatures,
  fogZoneFeatures,
  networkBounds,
  planFeatures,
  roadFeatures,
  routeFeatures,
} from "./layers";

/** The plan picked for preview: drawn over the committed routes, never saved. */
export interface MapPreview {
  option: RecoveryOption;
  stops: PlanStop[];
}

const PREVIEW = { new: "#059669", dropped: "#dc2626" };
const EMPTY: GeoJSON.FeatureCollection = {
  type: "FeatureCollection",
  features: [],
};

const FOG = { slowdown: "#d97706", closure: "#dc2626", upcoming: "#64748b" };

type Status = "loading" | "ready" | "tiles-failed" | "unsupported";

const PLACE_STYLE: Record<string, string> = {
  warehouse: "bg-slate-900 text-white",
  customer: "bg-emerald-600 text-white",
  hub: "bg-amber-500 text-white",
};

/**
 * MapLibre with an inline style: a plain background, an optional raster base
 * map, and our own road, route, place and truck layers. Places and trucks are
 * HTML markers, so they need no font or sprite downloads. Loaded lazily, so
 * the rest of the page does not wait for the map library.
 */
export default function RunMap({
  synced,
  live,
  impacts,
  minute,
  preview = null,
  height = "h-[480px]",
}: {
  synced: Synced;
  /** State at the current whole minute, for route and fog highlights. */
  live: NetworkSnapshot;
  impacts: OrderImpact[];
  minute: number;
  /** A plan being previewed, drawn in its own layers over the committed routes. */
  preview?: MapPreview | null;
  /** Tailwind height class for the map area. */
  height?: string;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const at = (m: number) => clockAt(m, synced.run.clockStartLabel);
  const container = useRef<HTMLDivElement>(null);
  const map = useRef<MapLibreMap | null>(null);
  const latest = useRef(synced);
  latest.current = synced;
  const [status, setStatus] = useState<Status>("loading");
  const runId = synced.run.runId;

  useEffect(() => {
    let disposed = false;
    let frame = 0;
    const trucks = new Map<string, Marker>();

    {
      if (!container.current) return;
      const s = latest.current.run.snapshot;
      let m: MapLibreMap;
      try {
        m = new MapLibreMap({
          container: container.current,
          bounds: networkBounds(s),
          // Less padding on narrow screens, so the corridor fills a phone's map.
          fitBoundsOptions: {
            padding: container.current.clientWidth < 640 ? 16 : 56,
          },
          attributionControl: { compact: true },
          style: {
            version: 8,
            sources: {
              // OpenStreetMap's standard tiles: no key, attribution required,
              // light use only (https://operations.osmfoundation.org/policies/tiles/).
              basemap: {
                type: "raster",
                tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
                tileSize: 256,
                maxzoom: 19,
                attribution:
                  '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
              },
            },
            layers: [
              {
                id: "background",
                type: "background",
                paint: { "background-color": "#eef2f6" },
              },
              {
                id: "basemap",
                type: "raster",
                source: "basemap",
                // Greyed and faded so FrostRoute's own roads and trucks stand out.
                paint: {
                  "raster-opacity": 0.55,
                  "raster-saturation": -0.85,
                  "raster-contrast": -0.15,
                },
              },
            ],
          },
        });
      } catch {
        setStatus("unsupported");
        return;
      }
      map.current = m;
      m.addControl(new NavigationControl({ showCompass: false }));

      m.on("error", (e) => {
        const sourceId = (e as { sourceId?: string }).sourceId;
        if (sourceId === "basemap") setStatus("tiles-failed");
      });

      // A click on the map itself, not on a place, closes the details card.
      m.on("click", () => setSelected(null));
      m.on("load", () => {
        if (disposed) return;
        const first = latest.current.run.snapshot;
        const atNow = minuteNow(latest.current);
        m.addSource("fog-zones", {
          type: "geojson",
          data: fogZoneFeatures(first, atNow),
        });
        m.addSource("fog-roads", {
          type: "geojson",
          data: fogRoadFeatures(first, atNow),
        });
        // Fog sits under the roads: a faint outline where fog can form, a wash where it is.
        m.addLayer({
          id: "fog-zones-fill",
          type: "fill",
          source: "fog-zones",
          paint: {
            "fill-color": [
              "match",
              ["get", "state"],
              "closure",
              FOG.closure,
              "slowdown",
              FOG.slowdown,
              FOG.upcoming,
            ],
            "fill-opacity": [
              "match",
              ["get", "state"],
              "none",
              0,
              "upcoming",
              0.12,
              0.28,
            ],
          },
        });
        m.addLayer({
          id: "fog-zones-outline",
          type: "line",
          source: "fog-zones",
          paint: {
            "line-color": "#475569",
            "line-width": 1.5,
            "line-opacity": 0.7,
            "line-dasharray": [3, 2],
          },
        });
        m.addSource("roads", { type: "geojson", data: roadFeatures(s) });
        m.addSource("routes", {
          type: "geojson",
          data: routeFeatures(latest.current.run.snapshot),
        });
        // A white casing keeps roads legible on any background.
        m.addLayer({
          id: "roads-casing",
          type: "line",
          source: "roads",
          layout: { "line-cap": "round", "line-join": "round" },
          paint: { "line-color": "#ffffff", "line-width": 7 },
        });
        m.addLayer({
          id: "roads",
          type: "line",
          source: "roads",
          layout: { "line-cap": "round", "line-join": "round" },
          paint: {
            "line-color": [
              "match",
              ["get", "kind"],
              "expressway",
              ROAD_COLOURS.expressway,
              "highway",
              ROAD_COLOURS.highway,
              "state",
              ROAD_COLOURS.state,
              ROAD_COLOURS.city,
            ],
            "line-width": [
              "match",
              ["get", "kind"],
              "expressway",
              4.5,
              "highway",
              3.5,
              2.5,
            ],
            "line-dasharray": [
              "match",
              ["get", "kind"],
              "state",
              ["literal", [2, 1.5]],
              ["literal", [1, 0]],
            ],
          },
        });
        // Roads in fog: amber while slowed, red while closed, grey before it starts.
        m.addLayer({
          id: "fog-roads",
          type: "line",
          source: "fog-roads",
          layout: { "line-cap": "round", "line-join": "round" },
          paint: {
            "line-color": [
              "match",
              ["get", "state"],
              "closure",
              FOG.closure,
              "slowdown",
              FOG.slowdown,
              FOG.upcoming,
            ],
            "line-width": 12,
            "line-opacity": 0.45,
          },
        });
        m.addLayer({
          id: "routes",
          type: "line",
          source: "routes",
          layout: { "line-cap": "round", "line-join": "round" },
          paint: {
            "line-color": [
              "match",
              ["get", "status"],
              "in-transit",
              "#0284c7",
              "#a855f7",
            ],
            "line-width": 4,
            "line-opacity": 0.85,
          },
        });
        // A previewed plan: its new roads in green, the planned roads it
        // would leave dashed in red, and the stops it changes. Its own source,
        // so the committed routes above are never touched.
        m.addSource("plan-preview", { type: "geojson", data: EMPTY });
        m.addLayer({
          id: "plan-dropped",
          type: "line",
          source: "plan-preview",
          filter: ["==", ["get", "role"], "dropped"],
          layout: { "line-cap": "round", "line-join": "round" },
          paint: {
            "line-color": PREVIEW.dropped,
            "line-width": 3,
            "line-dasharray": [2, 2],
          },
        });
        m.addLayer({
          id: "plan-new",
          type: "line",
          source: "plan-preview",
          filter: ["==", ["get", "role"], "new"],
          layout: { "line-cap": "round", "line-join": "round" },
          paint: {
            "line-color": PREVIEW.new,
            "line-width": 6,
            "line-opacity": 0.8,
          },
        });
        m.addLayer({
          id: "plan-stops",
          type: "circle",
          source: "plan-preview",
          filter: ["==", ["get", "role"], "stop"],
          paint: {
            "circle-radius": 9,
            "circle-color": "#ffffff",
            "circle-stroke-color": PREVIEW.new,
            "circle-stroke-width": 3,
          },
        });

        for (const loc of s.locations) {
          const el = document.createElement("div");
          el.className = `rounded-md px-1.5 py-0.5 text-[11px] font-medium shadow ${PLACE_STYLE[loc.kind] ?? ""}`;
          el.textContent = loc.name.split(",")[0] ?? loc.id;
          el.title = `${loc.name}: click for stock and orders`;
          el.dataset.place = loc.id;
          el.setAttribute("role", "button");
          el.tabIndex = 0;
          el.style.cursor = "pointer";
          const open = (e: Event) => {
            e.stopPropagation();
            setSelected(loc.id);
          };
          el.addEventListener("click", open);
          el.addEventListener("keydown", (e) => {
            if (e.key === "Enter" || e.key === " ") open(e);
          });
          new Marker({ element: el, anchor: "bottom", offset: [0, -4] })
            .setLngLat([loc.lng, loc.lat])
            .addTo(m);
        }
        for (const v of s.vehicles) {
          const el = document.createElement("div");
          el.className =
            "flex h-7 w-7 items-center justify-center rounded-full border-2 border-white bg-sky-600 text-[10px] font-bold text-white shadow-lg";
          el.textContent = v.id.replace("TRK-", "T");
          el.title = v.name;
          el.dataset.vehicle = v.id;
          trucks.set(
            v.id,
            new Marker({ element: el }).setLngLat([0, 0]).addTo(m),
          );
        }

        // Positions are computed every frame from the clock, never stored.
        const draw = () => {
          const live = latest.current;
          const minute = minuteNow(live);
          for (const [id, p] of vehiclePositions(live.run.snapshot, minute)) {
            trucks.get(id)?.setLngLat(p.lngLat);
            const el = trucks.get(id)?.getElement();
            if (el) {
              const waiting = p.hold !== null || p.stranded;
              el.dataset.moving = String(p.shipmentId !== null);
              el.dataset.state = p.hold
                ? "holding"
                : p.stranded
                  ? "stranded"
                  : "normal";
              el.classList.toggle("bg-sky-600", !waiting);
              el.classList.toggle("bg-amber-500", waiting);
            }
          }
          frame = requestAnimationFrame(draw);
        };
        draw();
        setStatus((current) => (current === "loading" ? "ready" : current));
      });
    }

    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      map.current?.remove();
      map.current = null;
    };
  }, [runId]);

  // Refresh route highlights when a shipment departs or arrives.
  const statusKey = live.shipments.map((x) => `${x.id}:${x.status}`).join();
  useEffect(() => {
    const source = map.current?.getSource("routes") as
      GeoJSONSource | undefined;
    void source?.setData(routeFeatures(live));
    // statusKey stands in for `live`: only departures and arrivals change the routes.
  }, [statusKey, status]);

  // Refresh fog when an event is added or one starts or ends.
  const fog = fogKey(live, minute);
  useEffect(() => {
    const m = map.current;
    const zones = m?.getSource("fog-zones") as GeoJSONSource | undefined;
    const roads = m?.getSource("fog-roads") as GeoJSONSource | undefined;
    void zones?.setData(fogZoneFeatures(live, minute));
    void roads?.setData(fogRoadFeatures(live, minute));
    // fog stands in for `live` and `minute`: only fog state changes matter here.
  }, [fog, status]);

  // Draw the previewed plan, or clear it. Keyed by the plan, not the minute.
  const previewKey = preview ? preview.option.id : "";
  useEffect(() => {
    const source = map.current?.getSource("plan-preview") as
      GeoJSONSource | undefined;
    void source?.setData(
      preview ? planFeatures(live, preview.option, preview.stops) : EMPTY,
    );
    if (map.current && container.current) {
      container.current.dataset.preview = previewKey;
    }
    // previewKey stands in for `preview` and `live`: only a new plan changes the drawing.
  }, [previewKey, status]);

  // Live: the card re-renders as trucks leave, arrive and stock moves.
  const details = selected ? placeDetails(live, impacts, selected, at) : null;

  // Each truck marker's tooltip says what it is doing now.
  const roles = live.vehicles
    .map((v) => `${v.id}=${v.name}: ${truckRole(live, v.id, at)}`)
    .join("|");
  useEffect(() => {
    for (const entry of roles.split("|")) {
      const [id, title] = entry.split(/=(.*)/s) as [string, string];
      const el = container.current?.querySelector<HTMLElement>(
        `[data-vehicle="${id}"]`,
      );
      if (el) el.title = title;
    }
  }, [roles, status]);

  return (
    <section className="overflow-hidden rounded-2xl border border-line bg-white">
      {/* Sized with h-full, not absolute inset-0: MapLibre's CSS sets position: relative on its container. */}
      <div className={`relative ${height}`}>
        <div ref={container} className="h-full w-full" data-testid="map" />
        {details && (
          <div
            className="absolute top-3 left-3 z-10 w-72 max-w-[calc(100%-1.5rem)] rounded-xl bg-white/95 p-3 text-sm shadow-lg"
            data-testid="place-card"
            role="dialog"
            aria-label={details.name}
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="font-semibold">{details.name}</p>
                <p className="text-xs text-slate-500">{details.kind}</p>
              </div>
              <button
                className="cursor-pointer rounded px-1.5 text-slate-500 hover:bg-slate-100"
                aria-label="Close"
                onClick={() => setSelected(null)}
              >
                ×
              </button>
            </div>
            <ul className="mt-2 space-y-1 text-slate-700">
              {details.lines.map((l) => (
                <li key={l}>{l}</li>
              ))}
            </ul>
          </div>
        )}
      </div>
      {status !== "ready" && (
        <p
          className="border-b border-slate-100 bg-amber-50 px-4 py-1.5 text-xs text-amber-800"
          role="status"
          data-testid="map-status"
        >
          {status === "loading" && "Loading map…"}
          {status === "tiles-failed" &&
            "Base map tiles unavailable. Roads, places and trucks are drawn from FrostRoute's own data."}
          {status === "unsupported" &&
            "This browser cannot draw the map (WebGL is off). The tables below show the same state."}
        </p>
      )}
      <div className="flex flex-wrap gap-4 px-4 py-2 text-xs text-slate-600">
        <span>
          <span className="mr-1 inline-block h-1 w-5 bg-slate-800 align-middle" />
          Expressway
        </span>
        <span>
          <span className="mr-1 inline-block h-1 w-5 bg-slate-600 align-middle" />
          National highway
        </span>
        <span>
          <span className="mr-1 inline-block h-1 w-5 border-t-2 border-dashed border-slate-400 align-middle" />
          State road
        </span>
        <span>
          <span className="mr-1 inline-block h-1 w-5 bg-sky-600 align-middle" />
          Moving shipment
        </span>
        <span>
          <span className="mr-1 inline-block h-1 w-5 bg-purple-500 align-middle" />
          Planned shipment
        </span>
        {preview && (
          <span data-testid="preview-legend">
            <span className="mr-1 inline-block h-1.5 w-5 bg-emerald-600 align-middle" />
            Previewed plan, not approved
            {preview.option.changes.reroutes.length > 0 && (
              <>
                {" "}
                <span className="mr-1 ml-2 inline-block h-1 w-5 border-t-2 border-dashed border-red-600 align-middle" />
                Roads it would leave
              </>
            )}
          </span>
        )}
        <span>
          <span className="mr-1 inline-block h-2 w-5 bg-amber-600/50 align-middle" />
          Fog, slowed
        </span>
        <span>
          <span className="mr-1 inline-block h-2 w-5 bg-red-600/50 align-middle" />
          Fog, closed
        </span>
        <span>
          <span className="mr-1 inline-block h-3 w-3 rounded-full bg-amber-500 align-middle" />
          Truck holding or stranded
        </span>
        <span className="text-slate-500">
          Click a place for its stock and orders.
        </span>
        <span className="ml-auto" data-testid="road-source">
          {roadSourceLabel(synced.run.snapshot)}
        </span>
      </div>
    </section>
  );
}
