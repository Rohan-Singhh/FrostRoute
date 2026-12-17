// Captures OSM-based road geometry and distance for the demo corridor from the
// public OSRM router, then derives the app's road data from that capture.
//   node scripts/capture-roads.ts --fetch   asks OSRM again and rewrites data/osm/capture.json
//   node scripts/capture-roads.ts           rebuilds the derived files from the stored capture
// Derived files: data/roads.json, data/scenarios/fog.json, data/road-stretches.json
// and the location coordinates in data/network.json. The app and the tests never call OSRM.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { parseArgs } from "node:util";

import {
  CORRIDORS,
  PROFILE,
  SERVER,
  derive,
  resolveSplits,
  roadRequests,
  routeUrl,
  type Capture,
  type LngLat,
  type OsrmRoute,
} from "./lib/roads.ts";

const CAPTURE = "data/osm/capture.json";
const ROADS = "data/roads.json";
const FOG = "data/scenarios/fog.json";
const NETWORK = "data/network.json";
const STRETCHES = "data/road-stretches.json";

let lastCall = 0;
async function fetchRoute(url: string): Promise<OsrmRoute> {
  for (let attempt = 1; ; attempt++) {
    // The public server asks for at most one request per second.
    const wait = lastCall + 1100 - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastCall = Date.now();
    try {
      const res = await fetch(url, {
        headers: { "user-agent": "frostroute-road-capture/1.0 (one-off)" },
      });
      const body = (await res.json()) as OsrmRoute;
      if (res.ok && body.code === "Ok") return body;
      throw new Error(`${res.status} ${body.code}`);
    } catch (err) {
      if (attempt >= 4)
        throw new Error(`OSRM failed for ${url}`, { cause: err });
      await new Promise((r) => setTimeout(r, 2000 * attempt));
    }
  }
}

async function fetchCapture(): Promise<Capture> {
  const capture: Capture = {
    note:
      "Raw OSRM responses used to build data/roads.json. OSM-based route geometry and distance " +
      "from the public OSRM demo server (car profile); © OpenStreetMap contributors. " +
      "Not verified truck routes.",
    capturedAt: new Date().toISOString(),
    server: SERVER,
    profile: `${PROFILE} (OSRM's car profile)`,
    corridors: {},
    roads: {},
  };
  const nodes = new Map<string, LngLat>();
  for (const c of CORRIDORS) {
    const via = c.via.map((v) => (typeof v === "string" ? nodes.get(v)! : v));
    const request = routeUrl(via);
    console.log(`corridor ${c.id}`);
    const response = await fetchRoute(request);
    capture.corridors[c.id] = { request, response };
    const points = resolveSplits(c, response, nodes);
    const requests = roadRequests(c, response, points, nodes);
    for (const [k, road] of c.roads.entries()) {
      const roadRequest = routeUrl(requests[k]!);
      console.log(`  road ${road.id}`);
      capture.roads[road.id] = {
        request: roadRequest,
        response: await fetchRoute(roadRequest),
      };
    }
  }
  return capture;
}

// ---- Main ---------------------------------------------------------------

const { values } = parseArgs({ options: { fetch: { type: "boolean" } } });
let capture: Capture;
if (values.fetch || !existsSync(CAPTURE)) {
  capture = await fetchCapture();
  mkdirSync("data/osm", { recursive: true });
  writeFileSync(CAPTURE, JSON.stringify(capture) + "\n");
  console.log(`wrote ${CAPTURE}`);
} else {
  capture = JSON.parse(readFileSync(CAPTURE, "utf8")) as Capture;
}

const { nodes, roads, fog, stretches, report } = derive(capture);
console.log(report.join("\n"));

const network = JSON.parse(readFileSync(NETWORK, "utf8"));
for (const loc of network.snapshot.locations as {
  id: string;
  lat: number;
  lng: number;
}[]) {
  const p = nodes.get(loc.id);
  if (!p) throw new Error(`location ${loc.id} is on no corridor`);
  loc.lng = p[0];
  loc.lat = p[1];
}
writeFileSync(NETWORK, JSON.stringify(network, null, 2) + "\n");
writeFileSync(ROADS, JSON.stringify(roads, null, 2) + "\n");
writeFileSync(FOG, JSON.stringify(fog, null, 2) + "\n");
writeFileSync(STRETCHES, JSON.stringify(stretches, null, 2) + "\n");
spawnSync("npx", ["prettier", "--write", NETWORK, ROADS, FOG, STRETCHES], {
  stdio: "ignore",
});
console.log(
  `wrote ${ROADS}, ${FOG}, ${STRETCHES} and the location coordinates in ${NETWORK}`,
);
