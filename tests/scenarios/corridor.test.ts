import { describe, expect, it } from "vitest";
import type {
  Disruption,
  NetworkSnapshot,
} from "../../packages/contracts/src/index";
import {
  edgeCoverage,
  edgesInZone,
  orderImpacts,
  routeTimeline,
  type LngLat,
} from "../../packages/engine/src/index";
import { loadFixture } from "../../apps/api/src/fixtures";
import { PRESET_FOG } from "../../apps/web/src/fog";
import { derive, type Capture } from "../../scripts/lib/roads";
import capture from "../../data/osm/capture.json";
import roads from "../../data/roads.json";
import fogScenario from "../../data/scenarios/fog.json";
import network from "../../data/network.json";
import roadStretches from "../../data/road-stretches.json";

/**
 * The demo corridor: Delhi to Lucknow on OSM-based roads. These tests check
 * the data's provenance and the story it tells; engine mechanics are tested
 * on the synthetic network instead.
 */
const corridor = (): NetworkSnapshot =>
  structuredClone(loadFixture("winter-corridor")!.snapshot);

const zone = (s: NetworkSnapshot, id: string) =>
  s.fogZones.find((z) => z.id === id)!;

let n = 0;
function fog(
  s: NetworkSnapshot,
  zoneId: string,
  startMinute: number,
  lastsMinutes = 240,
  effect: Disruption["effect"] = { type: "slowdown", speedPercent: 40 },
): Disruption {
  return {
    id: `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`,
    kind: "fog",
    zoneId,
    edgeIds: edgesInZone(s, zone(s, zoneId)),
    injectedMinute: startMinute,
    startMinute,
    endMinute: startMinute + lastsMinutes,
    effect,
    requestDigest: "0".repeat(64),
  };
}

const withFog = (s: NetworkSnapshot, ...d: Disruption[]) => ({
  ...s,
  disruptions: d,
});

/** The preset as the page sends it at `minute`. */
const preset = (s: NetworkSnapshot, minute: number) =>
  fog(s, PRESET_FOG.zoneId, minute, PRESET_FOG.lastsMinutes, PRESET_FOG.effect);

const ALTERNATE = {
  id: "ALT",
  originId: "WH-A",
  destinationId: "CUST-C",
  route: ["E-A-MBD", "E-MBD-BLY", "E-BLY-C"],
  departMinute: 0,
};

describe("road data provenance", () => {
  it("is exactly what the stored OSRM capture produces", () => {
    // Nobody edits roads.json, the fog belts or the place coordinates by hand.
    const derived = derive(capture as unknown as Capture);
    expect(roads).toEqual(JSON.parse(JSON.stringify(derived.roads)));
    expect(fogScenario).toEqual(JSON.parse(JSON.stringify(derived.fog)));
    expect(roadStretches).toEqual(
      JSON.parse(JSON.stringify(derived.stretches)),
    );
    for (const loc of network.snapshot.locations) {
      expect([loc.lng, loc.lat]).toEqual(derived.nodes.get(loc.id));
    }
  });

  it("says where it came from and how times are estimated", () => {
    const s = corridor();
    expect(s.roads.source).toMatch(/OpenStreetMap/);
    expect(s.roads.source).toMatch(/estimates/);
    expect(s.roads.capturedOn).toBe(
      (capture as unknown as Capture).capturedAt.slice(0, 10),
    );
    expect(s.roads.speedsKmh).toEqual({
      expressway: 55,
      highway: 40,
      state: 30,
      city: 20,
    });
  });

  it("is connected: every place reaches every other", () => {
    const s = corridor();
    const next = new Map<string, string[]>();
    for (const e of s.roads.edges) {
      next.set(e.from, [...(next.get(e.from) ?? []), e.to]);
      next.set(e.to, [...(next.get(e.to) ?? []), e.from]);
    }
    const seen = new Set(["WH-A"]);
    for (const queue = ["WH-A"]; queue.length;) {
      for (const m of next.get(queue.shift()!) ?? []) {
        if (seen.has(m)) continue;
        seen.add(m);
        queue.push(m);
      }
    }
    expect(seen.size).toBe(s.locations.length + s.roads.junctions.length);
  });
});

describe("fog belts", () => {
  it("cover whole roads, so the one-third rule never has to decide", () => {
    const s = corridor();
    for (const z of s.fogZones) {
      for (const e of s.roads.edges) {
        const share = edgeCoverage(e, z.polygon as LngLat[]);
        expect(share <= 0.1 || share >= 0.9, `${z.id} ${e.id} ${share}`).toBe(
          true,
        );
      }
    }
  });

  it("follow the roads they are named for", () => {
    const s = corridor();
    expect(edgesInZone(s, zone(s, "FOG-YEW"))).toEqual([
      "E-JWR-MTR",
      "E-MTR-B",
    ]);
    expect(edgesInZone(s, zone(s, "FOG-AGE"))).toEqual(["E-B-H"]);
    expect(edgesInZone(s, zone(s, "FOG-ELK"))).toEqual(["E-H-KNJ"]);
    expect(edgesInZone(s, zone(s, "FOG-RHK"))).toEqual(["E-MBD-BLY"]);
  });
});

describe("the demo story", () => {
  it("starts with every order on time", () => {
    const s = corridor();
    for (const i of orderImpacts(s)) {
      expect(i.status).toBe("on-time");
      expect(i.originalEta).toBeLessThan(i.deadlineMinute);
    }
  });

  it("the preset fog threatens the Lucknow hospital order while TRK-1 is short of Agra", () => {
    const s = corridor();
    const agra = routeTimeline(
      s,
      s.shipments.find((x) => x.id === "SHP-1")!,
    ).legs.find((l) => l.edge.id === "E-MTR-B")!.endMinute;
    // Sent any time in the first three hours of the day, it makes ORD-1 late.
    for (let minute = 0; minute <= 180; minute += 15) {
      const i = orderImpacts(withFog(s, preset(s, minute))).find(
        (x) => x.orderId === "ORD-1",
      )!;
      expect(i.status, `fog at minute ${minute}`).toBe("threatened");
      expect(i.minutesLate).toBeGreaterThan(0);
    }
    // Sent after TRK-1 has left the belt, it changes nothing.
    const late = orderImpacts(withFog(s, preset(s, agra))).find(
      (x) => x.orderId === "ORD-1",
    )!;
    expect(late.delayMinutes).toBe(0);
  });
});

describe("the alternate route via Moradabad and Bareilly", () => {
  it("shares no road with the Yamuna Expressway belt", () => {
    const s = corridor();
    const yew = new Set(edgesInZone(s, zone(s, "FOG-YEW")));
    expect(ALTERNATE.route.some((id) => yew.has(id))).toBe(false);
  });

  it("stays usable during the main fog scenario", () => {
    const s = corridor();
    const clear = routeTimeline(s, ALTERNATE).arriveMinute;
    const foggy = withFog(s, preset(s, 0));
    expect(routeTimeline(foggy, ALTERNATE).arriveMinute).toBe(clear);
    const closed = withFog(s, fog(s, "FOG-YEW", 0, 600, { type: "closure" }));
    expect(routeTimeline(closed, ALTERNATE).arriveMinute).toBe(clear);
  });

  it("slows when its own Rohilkhand belt is fogged", () => {
    const s = corridor();
    const clear = routeTimeline(s, ALTERNATE).arriveMinute;
    // The truck reaches Moradabad about four hours in; this fog is there then.
    const foggy = withFog(s, fog(s, "FOG-RHK", 180));
    expect(routeTimeline(foggy, ALTERNATE).arriveMinute).toBeGreaterThan(clear);
    // ...and that fog leaves the main route alone.
    const main = s.shipments.find((x) => x.id === "SHP-1")!;
    expect(routeTimeline(foggy, main).arriveMinute).toBe(
      routeTimeline(s, main).arriveMinute,
    );
  });
});
