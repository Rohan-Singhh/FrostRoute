// The demo corridor's road data: what to capture from OSRM and how the app's
// road files are derived from that capture. No I/O: scripts/capture-roads.ts
// fetches and writes, and tests check the stored files against derive().
export type LngLat = [number, number];

export const SERVER = "https://router.project-osrm.org";
export const PROFILE = "driving";

/** Assumed average speeds for a loaded truck in winter. Estimates, not limits. */
export const SPEEDS_KMH = { expressway: 55, highway: 40, state: 30, city: 20 };
type RoadClass = keyof typeof SPEEDS_KMH;

/** Fog belts are drawn this far either side of the roads they follow. */
const FOG_HALF_WIDTH_KM = 8;

// ---- What to capture ----------------------------------------------------

/** A point where a corridor is cut into roads. */
type Split = {
  node: string;
  /** Nearest point of the corridor to this place... */
  near?: LngLat;
  /** ...or where the first step with this name starts / the last one ends. */
  stepStart?: RegExp;
  stepEnd?: RegExp;
  /** How far the found point may be from `near`. */
  withinKm?: number;
};

type RoadSpec = {
  id: string;
  name: string;
  /** Step names or refs the road is meant to follow. */
  follows: RegExp;
  /** Share of the road's distance that must be on `follows`. */
  minShare: number;
};

export type Corridor = {
  id: string;
  /** Points the whole corridor is routed through. Node IDs use resolved points. */
  via: (LngLat | string)[];
  splits: Split[];
  /** One road between each pair of consecutive splits. */
  roads: RoadSpec[];
};

const JUNCTIONS: Record<string, { name: string; truckStop: boolean }> = {
  "J-GRN": {
    name: "Greater Noida, start of the Yamuna Expressway",
    truckStop: false,
  },
  "J-JWR": { name: "Jewar, Yamuna Expressway", truckStop: true },
  "J-MTR": { name: "Mathura, Yamuna Expressway", truckStop: true },
  "J-KNJ": { name: "Kannauj, Agra–Lucknow Expressway", truckStop: false },
  "J-LKO": {
    name: "Lucknow, end of the Agra–Lucknow Expressway",
    truckStop: false,
  },
  "J-MBD": { name: "Moradabad, NH9", truckStop: true },
  "J-BLY": { name: "Bareilly, NH30", truckStop: true },
};

const NATIONAL = /\bN[HE]\s?\d/;

export const CORRIDORS: Corridor[] = [
  {
    id: "main",
    via: [
      [77.275, 28.53],
      [77.507, 28.463],
      [78.106, 27.2056],
      [80.946, 26.848],
    ],
    splits: [
      { node: "WH-A", near: [77.275, 28.53], withinKm: 1 },
      { node: "J-GRN", stepStart: /^Yamuna Expressway$/ },
      { node: "J-JWR", near: [77.556, 28.122], withinKm: 10 },
      { node: "J-MTR", near: [77.673, 27.492], withinKm: 15 },
      { node: "WH-B", near: [78.106, 27.2056], withinKm: 1 },
      { node: "HUB-H", near: [79.023, 26.776], withinKm: 25 },
      { node: "J-KNJ", near: [79.918, 27.055], withinKm: 25 },
      { node: "J-LKO", stepEnd: /^Agra - Lucknow Expressway$/ },
      { node: "CUST-C", near: [80.946, 26.848], withinKm: 1 },
    ],
    roads: [
      {
        id: "E-A-GRN",
        name: "Delhi DC to Greater Noida via the Noida–Greater Noida Expressway",
        follows: /Noida-Greater Noida Expressway|DND|Okhla/,
        minShare: 0.5,
      },
      {
        id: "E-GRN-JWR",
        name: "Yamuna Expressway, Greater Noida to Jewar",
        follows: /Yamuna Expressway/,
        minShare: 0.9,
      },
      {
        id: "E-JWR-MTR",
        name: "Yamuna Expressway, Jewar to Mathura",
        follows: /Yamuna Expressway/,
        minShare: 0.9,
      },
      {
        id: "E-MTR-B",
        name: "Yamuna Expressway, Mathura to Agra",
        follows: /Yamuna Expressway/,
        minShare: 0.9,
      },
      {
        id: "E-B-H",
        name: "Agra–Lucknow Expressway, Agra to Etawah",
        follows: /Agra - Lucknow Expressway/,
        minShare: 0.9,
      },
      {
        id: "E-H-KNJ",
        name: "Agra–Lucknow Expressway, Etawah to Kannauj",
        follows: /Agra - Lucknow Expressway/,
        minShare: 0.9,
      },
      {
        id: "E-KNJ-LKO",
        name: "Agra–Lucknow Expressway, Kannauj to Lucknow",
        follows: /Agra - Lucknow Expressway/,
        minShare: 0.9,
      },
      {
        id: "E-LKO-C",
        name: "Lucknow city, expressway to hospital",
        follows: /./,
        minShare: 0,
      },
    ],
  },
  {
    id: "nh19",
    via: ["HUB-H", [79.51, 26.47], [80.33, 26.45]],
    splits: [
      { node: "HUB-H" },
      { node: "WH-D", near: [80.33, 26.45], withinKm: 1 },
    ],
    roads: [
      {
        id: "E-H-D",
        name: "NH19, Etawah to Kanpur via Auraiya",
        follows: /NH19/,
        minShare: 0.8,
      },
    ],
  },
  {
    id: "nh27",
    via: ["WH-D", "CUST-C"],
    splits: [{ node: "WH-D" }, { node: "CUST-C" }],
    roads: [
      {
        id: "E-D-C",
        name: "Kanpur to Lucknow via the Kanpur–Lucknow Expressway and NH27",
        follows: /NH27|Kanpur-Lucknow/,
        minShare: 0.6,
      },
    ],
  },
  {
    id: "alternate",
    // Anchored at both cities: without them OSRM now prefers the Ganga Expressway.
    via: ["WH-A", [78.7, 28.85], [79.4, 28.38], [80.68, 27.57], "CUST-C"],
    splits: [
      { node: "WH-A" },
      { node: "J-MBD", near: [78.7, 28.85], withinKm: 1 },
      { node: "J-BLY", near: [79.4, 28.38], withinKm: 1 },
      { node: "CUST-C" },
    ],
    roads: [
      {
        id: "E-A-MBD",
        name: "Delhi to Moradabad via Hapur (Delhi–Meerut Expressway, NH9)",
        follows: /NH9|Delhi - Meerut Expressway/,
        minShare: 0.6,
      },
      {
        id: "E-MBD-BLY",
        name: "Moradabad to Bareilly via Rampur (NH9, NH530)",
        follows: NATIONAL,
        minShare: 0.7,
      },
      {
        id: "E-BLY-C",
        name: "NH30, Bareilly to Lucknow via Sitapur",
        follows: /NH30/,
        minShare: 0.8,
      },
    ],
  },
  {
    id: "jaipur",
    via: ["WH-B", [77.49, 27.22], [75.79, 26.91]],
    splits: [
      { node: "WH-B" },
      { node: "CUST-E", near: [75.79, 26.91], withinKm: 1 },
    ],
    roads: [
      {
        id: "E-B-E",
        name: "NH21, Agra to Jaipur via Bharatpur",
        follows: /NH21/,
        minShare: 0.8,
      },
    ],
  },
];

/** Fog belts and the roads each one follows. Drawn by us; not weather data. */
const FOG_ZONES = [
  {
    id: "FOG-YEW",
    name: "Yamuna Expressway belt, Jewar to Agra",
    roads: ["E-JWR-MTR", "E-MTR-B"],
  },
  {
    id: "FOG-AGE",
    name: "Agra–Lucknow Expressway belt, Agra to Etawah",
    roads: ["E-B-H"],
  },
  {
    id: "FOG-ELK",
    name: "Agra–Lucknow Expressway belt, Etawah to Kannauj",
    roads: ["E-H-KNJ"],
  },
  {
    id: "FOG-RHK",
    name: "Rohilkhand belt, Moradabad to Bareilly",
    roads: ["E-MBD-BLY"],
  },
];

// ---- OSRM ---------------------------------------------------------------

type Step = {
  name: string;
  ref?: string;
  distance: number;
  geometry: string;
};
export type OsrmRoute = {
  code: string;
  data_version?: string;
  routes: { distance: number; geometry: string; legs: { steps: Step[] }[] }[];
  waypoints: { location: LngLat; distance: number }[];
};
export type Captured = { request: string; response: OsrmRoute };
export type Capture = {
  note: string;
  capturedAt: string;
  server: string;
  profile: string;
  corridors: Record<string, Captured>;
  roads: Record<string, Captured>;
};

const fmt = (p: LngLat) => `${p[0].toFixed(6)},${p[1].toFixed(6)}`;
export const routeUrl = (points: LngLat[]) =>
  `${SERVER}/route/v1/${PROFILE}/${points.map(fmt).join(";")}` +
  "?overview=full&geometries=polyline6&steps=true";

/** Google's encoded polyline at 6 decimal places, as [lng, lat]. */
export function decode(encoded: string): LngLat[] {
  const out: LngLat[] = [];
  let i = 0;
  let lat = 0;
  let lng = 0;
  const next = () => {
    let shift = 0;
    let value = 0;
    let byte: number;
    do {
      byte = encoded.charCodeAt(i++) - 63;
      value |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    return value & 1 ? ~(value >> 1) : value >> 1;
  };
  while (i < encoded.length) {
    lat += next();
    lng += next();
    out.push([lng / 1e6, lat / 1e6]);
  }
  return out;
}

// ---- Geometry -----------------------------------------------------------

function metres(a: LngLat, b: LngLat): number {
  const r = Math.PI / 180;
  const h =
    Math.sin(((b[1] - a[1]) * r) / 2) ** 2 +
    Math.cos(a[1] * r) *
      Math.cos(b[1] * r) *
      Math.sin(((b[0] - a[0]) * r) / 2) ** 2;
  return 2 * 6_371_008.8 * Math.asin(Math.sqrt(h));
}

const lineMetres = (p: LngLat[]) =>
  p.slice(1).reduce((sum, q, i) => sum + metres(p[i]!, q), 0);

/** Kilometres on a local flat projection around `origin`. */
function project(p: LngLat, origin: LngLat): [number, number] {
  const kx = 111.32 * Math.cos((origin[1] * Math.PI) / 180);
  return [(p[0] - origin[0]) * kx, (p[1] - origin[1]) * 110.57];
}
function unproject(q: [number, number], origin: LngLat): LngLat {
  const kx = 111.32 * Math.cos((origin[1] * Math.PI) / 180);
  return [origin[0] + q[0] / kx, origin[1] + q[1] / 110.57];
}

/** Douglas–Peucker with the tolerance raised until at most `max` points remain. */
function simplify(points: LngLat[], max: number): LngLat[] {
  const origin = points[0]!;
  const xy = points.map((p) => project(p, origin));
  const keep = (tolKm: number) => {
    const marked = new Array<boolean>(xy.length).fill(false);
    marked[0] = marked[xy.length - 1] = true;
    const stack: [number, number][] = [[0, xy.length - 1]];
    while (stack.length) {
      const [a, b] = stack.pop()!;
      const [ax, ay] = xy[a]!;
      const [bx, by] = xy[b]!;
      const len = Math.hypot(bx - ax, by - ay) || 1e-9;
      let worst = -1;
      let at = -1;
      for (let i = a + 1; i < b; i++) {
        const [px, py] = xy[i]!;
        const d = Math.abs((bx - ax) * (ay - py) - (ax - px) * (by - ay)) / len;
        if (d > worst) [worst, at] = [d, i];
      }
      if (worst > tolKm) {
        marked[at] = true;
        stack.push([a, at], [at, b]);
      }
    }
    return points.filter((_, i) => marked[i]);
  };
  for (let tol = 0.02; ; tol *= 1.5) {
    const kept = keep(tol);
    if (kept.length <= max) return kept;
  }
}

const round5 = (p: LngLat): LngLat => [
  Math.round(p[0] * 1e5) / 1e5,
  Math.round(p[1] * 1e5) / 1e5,
];

function nearestIndex(points: LngLat[], target: LngLat, from: number) {
  let best = from;
  for (let i = from; i < points.length; i++) {
    if (metres(points[i]!, target) < metres(points[best]!, target)) best = i;
  }
  return best;
}

/** A band `halfKm` either side of a line, with square ends: a closed ring. */
function band(line: LngLat[], halfKm: number): LngLat[] {
  const origin = line[0]!;
  const xy = line.map((p) => project(p, origin));
  const normal = (a: [number, number], b: [number, number]) => {
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1e-9;
    return [-(b[1] - a[1]) / len, (b[0] - a[0]) / len] as const;
  };
  const left: LngLat[] = [];
  const right: LngLat[] = [];
  xy.forEach((p, i) => {
    const n1 = normal(xy[Math.max(0, i - 1)]!, xy[Math.max(1, i)]!);
    const n2 = normal(
      xy[Math.min(i, xy.length - 2)]!,
      xy[Math.min(i + 1, xy.length - 1)]!,
    );
    let nx = n1[0] + n2[0];
    let ny = n1[1] + n2[1];
    const len = Math.hypot(nx, ny) || 1e-9;
    nx /= len;
    ny /= len;
    // Keep the band's width through bends, up to a limit.
    const scale = Math.min(2, 1 / Math.max(0.5, nx * n1[0] + ny * n1[1]));
    const d = halfKm * scale;
    left.push(round5(unproject([p[0] + nx * d, p[1] + ny * d], origin)));
    right.push(round5(unproject([p[0] - nx * d, p[1] - ny * d], origin)));
  });
  const ring = [...left, ...right.reverse()];
  return [...ring, ring[0]!];
}

// ---- Capture ------------------------------------------------------------

const stepName = (s: Step) => `${s.ref ?? ""} | ${s.name}`;
const steps = (r: OsrmRoute) => r.routes[0]!.legs.flatMap((l) => l.steps);

function classify(s: Step): RoadClass {
  const label = `${s.ref ?? ""} ${s.name}`;
  if (/Expressway|\bNE\s?\d/.test(label)) return "expressway";
  if (/\bNH\s?\d/.test(label)) return "highway";
  if (/\bSH\s?\d/.test(label)) return "state";
  return "city";
}

/** Splits a corridor's geometry into node points, in order. */
export function resolveSplits(
  c: Corridor,
  route: OsrmRoute,
  nodes: Map<string, LngLat>,
): LngLat[] {
  const line = decode(route.routes[0]!.geometry);
  const all = steps(route);
  let from = 0;
  return c.splits.map((s, k) => {
    let target: LngLat;
    if (nodes.has(s.node) && !s.near && !s.stepStart && !s.stepEnd) {
      target = nodes.get(s.node)!;
    } else if (s.near) {
      target = s.near;
    } else {
      const re = (s.stepStart ?? s.stepEnd)!;
      const matching = all.filter((x) => re.test(x.name));
      if (!matching.length) throw new Error(`${c.id}: no step matches ${re}`);
      const g = decode(
        (s.stepStart ? matching[0]! : matching[matching.length - 1]!).geometry,
      );
      target = s.stepStart ? g[0]! : g[g.length - 1]!;
    }
    const i =
      k === 0
        ? 0
        : k === c.splits.length - 1
          ? line.length - 1
          : nearestIndex(line, target, from);
    from = i;
    const point = round5(line[i]!);
    const offKm = metres(point, target) / 1000;
    const limit = s.withinKm ?? (s.near ? 1 : 0.5);
    if (offKm > limit) {
      throw new Error(
        `${c.id}: ${s.node} is ${offKm.toFixed(1)} km from where it should be`,
      );
    }
    if (nodes.has(s.node) && metres(nodes.get(s.node)!, point) > 500) {
      throw new Error(`${c.id}: ${s.node} does not lie on this corridor`);
    }
    if (!nodes.has(s.node)) nodes.set(s.node, point);
    return nodes.get(s.node)!;
  });
}

/** Each road's request points: its ends plus the corridor's via points between them. */
export function roadRequests(
  c: Corridor,
  route: OsrmRoute,
  points: LngLat[],
  nodes: Map<string, LngLat>,
): LngLat[][] {
  const line = decode(route.routes[0]!.geometry);
  const via = c.via.map((v) => (typeof v === "string" ? nodes.get(v)! : v));
  const at = (p: LngLat) => nearestIndex(line, p, 0);
  return c.roads.map((_, k) => {
    const a = at(points[k]!);
    const b = at(points[k + 1]!);
    const inner = via.filter((v) => {
      const i = at(v);
      return i > a + 1 && i < b - 1;
    });
    return [points[k]!, ...inner, points[k + 1]!];
  });
}

// ---- Derive -------------------------------------------------------------

export function derive(capture: Capture) {
  const nodes = new Map<string, LngLat>();
  const edges: Record<string, unknown>[] = [];
  const stretches: Record<
    string,
    { ref: string; name: string; metres: number }[]
  > = {};
  const lines = new Map<string, LngLat[]>();
  const report: string[] = [];

  for (const c of CORRIDORS) {
    const corridor = capture.corridors[c.id];
    if (!corridor) throw new Error(`capture has no corridor ${c.id}`);
    const points = resolveSplits(c, corridor.response, nodes);
    const corridorLine = decode(corridor.response.routes[0]!.geometry);
    const requests = roadRequests(c, corridor.response, points, nodes);

    for (const [k, spec] of c.roads.entries()) {
      const captured = capture.roads[spec.id];
      if (!captured) throw new Error(`capture has no road ${spec.id}`);
      const from = points[k]!;
      const to = points[k + 1]!;
      if (captured.request !== routeUrl(requests[k]!)) {
        throw new Error(`${spec.id} was captured between different points`);
      }
      const route = captured.response.routes[0]!;
      const roadSteps = steps(captured.response);
      for (const w of captured.response.waypoints) {
        if (w.distance > 500) {
          throw new Error(
            `${spec.id}: a waypoint snapped ${Math.round(w.distance)} m away`,
          );
        }
      }

      // The road must follow the corridor: same length as the corridor between its ends.
      const a = nearestIndex(corridorLine, from, 0);
      const b = nearestIndex(corridorLine, to, a);
      const slice = lineMetres(corridorLine.slice(a, b + 1));
      if (Math.abs(route.distance - slice) / slice > 0.03) {
        throw new Error(
          `${spec.id}: ${(route.distance / 1000).toFixed(1)} km routed but the corridor has ${(slice / 1000).toFixed(1)} km`,
        );
      }

      // ...and the roads it is meant to.
      const on = roadSteps
        .filter((s) => spec.follows.test(stepName(s)))
        .reduce((sum, s) => sum + s.distance, 0);
      const share = on / route.distance;
      if (share < spec.minShare) {
        throw new Error(
          `${spec.id}: only ${(share * 100).toFixed(0)}% on ${spec.follows}; ` +
            roadSteps
              .map((s) => `${stepName(s)} ${(s.distance / 1000).toFixed(1)}`)
              .join(", "),
        );
      }

      // Truck time: each step's distance at its class's assumed speed.
      const byClass: Record<RoadClass, number> = {
        expressway: 0,
        highway: 0,
        state: 0,
        city: 0,
      };
      for (const s of roadSteps) byClass[classify(s)] += s.distance;
      const minutes = (Object.keys(byClass) as RoadClass[]).reduce(
        (sum, cls) => sum + (byClass[cls] / 1000 / SPEEDS_KMH[cls]) * 60,
        0,
      );
      const kind = (Object.keys(byClass) as RoadClass[]).reduce((x, y) =>
        byClass[y] > byClass[x] ? y : x,
      );

      // Named stretches (OSRM's ref and name) and their length, in driving
      // order of first appearance. Toll is priced by stretch name.
      const named = new Map<
        string,
        { ref: string; name: string; metres: number }
      >();
      for (const s of roadSteps) {
        const key = stepName(s);
        const entry = named.get(key) ?? {
          ref: s.ref ?? "",
          name: s.name,
          metres: 0,
        };
        entry.metres += s.distance;
        named.set(key, entry);
      }
      stretches[spec.id] = [...named.values()]
        .map((x) => ({ ...x, metres: Math.round(x.metres) }))
        .filter((x) => x.metres > 0);

      const full = decode(route.geometry);
      const line = simplify(full, 150).map(round5);
      line[0] = from;
      line[line.length - 1] = to;
      lines.set(spec.id, line);
      edges.push({
        id: spec.id,
        name: spec.name,
        kind: kind === "highway" ? "highway" : kind,
        from: c.splits[k]!.node,
        to: c.splits[k + 1]!.node,
        lengthMetres: Math.round(route.distance),
        travelMinutes: Math.max(1, Math.round(minutes)),
        coordinates: line,
      });
      report.push(
        `${spec.id.padEnd(10)} ${(route.distance / 1000).toFixed(1).padStart(6)} km ` +
          `${String(Math.round(minutes)).padStart(4)} min  ${(share * 100).toFixed(0)}% on route  ` +
          (Object.keys(byClass) as RoadClass[])
            .filter((k) => byClass[k] > 0)
            .map((k) => `${k} ${(byClass[k] / 1000).toFixed(1)}`)
            .join(", "),
      );
    }
  }

  const capturedOn = capture.capturedAt.slice(0, 10);
  const roads = {
    source:
      `OSM-based route geometry and distance: © OpenStreetMap contributors, routed by the public OSRM server ` +
      `(car profile) on ${capturedOn}. Truck times are estimates: each stretch's distance at an assumed ` +
      `average speed for a loaded truck in winter. Not verified truck routes.`,
    capturedOn,
    speedsKmh: SPEEDS_KMH,
    junctions: Object.entries(JUNCTIONS).map(([id, j]) => {
      const p = nodes.get(id);
      if (!p) throw new Error(`junction ${id} is on no corridor`);
      return { id, name: j.name, lat: p[1], lng: p[0], truckStop: j.truckStop };
    }),
    edges,
  };

  const fog = {
    source:
      "Illustrative fog belts drawn along roads where winter fog is common. Not weather data. " +
      "Each belt covers whole roads: roads are cut where a belt starts and ends.",
    zones: FOG_ZONES.map((z) => {
      const line = z.roads.flatMap((id, i) => {
        const l = lines.get(id);
        if (!l) throw new Error(`fog zone ${z.id} names unknown road ${id}`);
        return i === 0 ? l : l.slice(1);
      });
      return {
        id: z.id,
        name: z.name,
        polygon: band(simplify(line, 24), FOG_HALF_WIDTH_KM),
      };
    }),
  };

  const roadStretches = {
    source:
      `Named stretches of each road and their length, from the same OSRM capture (${capturedOn}): ` +
      `OSRM's road reference and name for each step. Used to price tolls by stretch.`,
    capturedOn,
    edges: stretches,
  };

  return { nodes, roads, fog, stretches: roadStretches, report };
}
