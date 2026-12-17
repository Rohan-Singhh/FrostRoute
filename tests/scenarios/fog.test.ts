import { describe, expect, it } from "vitest";
import {
  ApiErrorSchema,
  CreatedRunSchema,
  RunViewSchema,
  type Disruption,
  type NetworkSnapshot,
  type RunView,
} from "../../packages/contracts/src/index";
import {
  advanceTo,
  edgesInZone,
  orderImpacts,
  positionAt,
  routeTimeline,
  validateNetwork,
  vehiclePositions,
} from "../../packages/engine/src/index";
import { createApi, type Logger } from "../../apps/api/src/app";
import { loadFixture } from "../../apps/api/src/fixtures";
import { synthetic } from "../fixtures/synthetic";
import { MemoryRunRepo } from "../../apps/api/src/storage/runRepo";
import { itemsToRun, runToItems } from "../../apps/api/src/storage/runItems";

// Engine behaviour runs on the small synthetic network, whose travel times are
// round numbers; the API tests at the end use the demo corridor.
const fixture = (): NetworkSnapshot => synthetic();

let n = 0;
/** A disruption as the API would store it; edges default to the zone's. */
function fog(
  s: NetworkSnapshot,
  d: Partial<Disruption> & Pick<Disruption, "startMinute" | "endMinute">,
): Disruption {
  const zoneId = d.zoneId ?? "FOG-KNL";
  return {
    id: `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`,
    kind: "fog",
    zoneId,
    injectedMinute: d.startMinute,
    effect: { type: "slowdown", speedPercent: 40 },
    requestDigest: "0".repeat(64),
    ...d,
    edgeIds:
      d.edgeIds ??
      edgesInZone(
        s,
        s.fogZones.find((z) => z.id === zoneId)!,
      ),
  };
}

const withFog = (...make: ((s: NetworkSnapshot) => Disruption)[]) => {
  const s = fixture();
  s.disruptions = make.map((m) => m(s));
  return s;
};

const shipment = (s: NetworkSnapshot, id: string) =>
  s.shipments.find((x) => x.id === id)!;
const arrival = (s: NetworkSnapshot, id: string) =>
  routeTimeline(s, shipment(s, id)).arriveMinute;
const impact = (s: NetworkSnapshot, orderId: string) =>
  orderImpacts(s).find((i) => i.orderId === orderId)!;

describe("fog zones", () => {
  it("cover every road mostly inside them, and only those", () => {
    const s = fixture();
    const zone = (id: string) =>
      edgesInZone(
        s,
        s.fogZones.find((z) => z.id === id)!,
      );
    // The main road and the H–SML road share the KNL zone.
    expect(zone("FOG-KNL")).toEqual(["E-B-KNL", "E-KNL-H", "E-H-SML"]);
    expect(zone("FOG-YMN")).toEqual(["E-YNR-SML", "E-SML-C", "E-H-SML"]);
    expect(zone("FOG-AMB")).toEqual(["E-RJP-B", "E-RJP-ZRK", "E-B-ZRK"]);
  });

  it("start with no disruptions and the original timetable", () => {
    const s = fixture();
    expect(s.disruptions).toEqual([]);
    expect(arrival(s, "SHP-1")).toBe(500);
    expect(impact(s, "ORD-1")).toMatchObject({
      originalEta: 500,
      revisedEta: 500,
      delayMinutes: 0,
      status: "on-time",
    });
  });
});

describe("fog slowdowns", () => {
  it("fog behind a truck has no effect", () => {
    // TRK-1 leaves the AMB zone at 147 and TRK-3 at 193; this fog starts at 200.
    const s = withFog((s) =>
      fog(s, { zoneId: "FOG-AMB", startMinute: 200, endMinute: 400 }),
    );
    expect(arrival(s, "SHP-1")).toBe(500);
    expect(arrival(s, "SHP-2")).toBe(223);
    expect(orderImpacts(s).every((i) => i.status === "on-time")).toBe(true);
    expect(routeTimeline(s, shipment(s, "SHP-1")).disruptionIds).toEqual([]);
  });

  it("fog ahead changes the ETA and threatens the deadline", () => {
    const s = withFog((s) => fog(s, { startMinute: 180, endMinute: 420 }));
    // E-B-KNL: 33 of 111 min driven by 180, the other 78 at 40% take 195 → 375.
    // E-KNL-H: 45 min at 40% covers 18 of 46; the last 28 at full speed → 448.
    // Then 82 + 114 at full speed → 644.
    expect(arrival(s, "SHP-1")).toBe(644);
    expect(impact(s, "ORD-1")).toMatchObject({
      originalEta: 500,
      revisedEta: 644,
      deadlineMinute: 540,
      delayMinutes: 144,
      minutesLate: 104,
      status: "threatened",
    });
  });

  it("a second road in the same zone slows too", () => {
    const s = withFog((s) => fog(s, { startMinute: 180, endMinute: 420 }));
    const acrossYamuna = {
      id: "SHP-X",
      route: ["E-H-SML"],
      originId: "HUB-H",
      destinationId: "J-SML",
      departMinute: 200,
    };
    expect(routeTimeline(s, acrossYamuna, []).arriveMinute).toBe(260);
    expect(routeTimeline(s, acrossYamuna).arriveMinute).toBe(350); // 60 min at 40%
  });

  it("an expired disruption stops affecting later roads", () => {
    const ended = withFog((s) => fog(s, { startMinute: 100, endMinute: 140 }));
    expect(arrival(ended, "SHP-1")).toBe(500); // over before TRK-1 reaches the belt
    // 20 min at 40% loses 12 min on E-B-KNL; E-KNL-H is clear.
    const brief = withFog((s) => fog(s, { startMinute: 180, endMinute: 200 }));
    const t = routeTimeline(brief, shipment(brief, "SHP-1"));
    expect(t.arriveMinute).toBe(512);
    const knlH = t.legs.find((l) => l.edge.id === "E-KNL-H")!;
    expect(knlH.endMinute - knlH.startMinute).toBe(46);
  });

  it("small delays inside the slack are delayed, not threatened", () => {
    const s = withFog((s) => fog(s, { startMinute: 180, endMinute: 200 }));
    expect(impact(s, "ORD-1")).toMatchObject({
      revisedEta: 512,
      minutesLate: 0,
      status: "delayed",
    });
  });

  it("overlapping windows use the slowest speed", () => {
    const slow = withFog((s) => fog(s, { startMinute: 180, endMinute: 420 }));
    const both = withFog(
      (s) => fog(s, { startMinute: 180, endMinute: 420 }),
      (s) =>
        fog(s, {
          startMinute: 180,
          endMinute: 420,
          effect: { type: "slowdown", speedPercent: 80 },
        }),
    );
    expect(arrival(both, "SHP-1")).toBe(arrival(slow, "SHP-1"));
  });

  it("is deterministic and positions follow the slower pace", () => {
    const a = withFog((s) => fog(s, { startMinute: 180, endMinute: 420 }));
    const b = structuredClone(a);
    expect(routeTimeline(a, shipment(a, "SHP-1"))).toEqual(
      routeTimeline(b, shipment(b, "SHP-1")),
    );
    const t = routeTimeline(a, shipment(a, "SHP-1"));
    const leg = t.legs.find((l) => l.edge.id === "E-B-KNL")!;
    const at = (m: number) => positionAt(t, m).progress;
    expect(at(180)).toBeCloseTo(33 / 111, 9);
    // 40% speed: 10 minutes moves 4 minutes' worth of road.
    expect(at(190) - at(180)).toBeCloseTo(4 / 111, 9);
    expect(leg.endMinute).toBeCloseTo(375, 9);
  });
});

describe("fog closures", () => {
  it("a closure ahead holds the truck at a permitted point", () => {
    // Announced at 100: when TRK-1 reaches Warehouse B at 147, the next road is closed.
    const s = withFog((s) =>
      fog(s, {
        injectedMinute: 100,
        startMinute: 140,
        endMinute: 360,
        effect: { type: "closure" },
      }),
    );
    const t = routeTimeline(s, shipment(s, "SHP-1"));
    expect(t.holds).toMatchObject([
      { nodeId: "WH-B", startMinute: 147, endMinute: 360, permitted: true },
    ]);
    expect(t.arriveMinute).toBe(713); // 500 + 213 min held
    const pos = vehiclePositions(s, 200).get("TRK-1")!;
    expect(pos).toMatchObject({ atNode: "WH-B", stranded: false });
    expect(pos.hold?.nodeId).toBe("WH-B");
  });

  it("waits at the last permitted point rather than at a road entry", () => {
    // Customer E's road closes 160–260. TRK-3 would reach J-ZRK, which is
    // not a truck stop, at 193; known at 100, so it waits at Warehouse B.
    const s = withFog((s) =>
      fog(s, {
        edgeIds: ["E-ZRK-E"],
        zoneId: "FOG-AMB",
        injectedMinute: 100,
        startMinute: 160,
        endMinute: 260,
        effect: { type: "closure" },
      }),
    );
    const t = routeTimeline(s, shipment(s, "SHP-2"));
    expect(t.holds).toMatchObject([
      { nodeId: "WH-B", startMinute: 150, endMinute: 217, permitted: true },
    ]);
    expect(t.arriveMinute).toBe(290);
  });

  it("flags an entry hold when no permitted point is left", () => {
    // Announced at 180, after TRK-3 left Warehouse B: it can only stop at J-ZRK.
    const s = withFog((s) =>
      fog(s, {
        edgeIds: ["E-ZRK-E"],
        zoneId: "FOG-AMB",
        injectedMinute: 180,
        startMinute: 180,
        endMinute: 260,
        effect: { type: "closure" },
      }),
    );
    const t = routeTimeline(s, shipment(s, "SHP-2"));
    expect(t.holds).toMatchObject([
      { nodeId: "J-ZRK", startMinute: 193, endMinute: 260, permitted: false },
    ]);
    expect(impact(s, "ORD-2").holds[0]).toMatchObject({
      vehicleId: "TRK-3",
      permitted: false,
    });
  });

  it("strands a truck already on the road until it reopens", () => {
    const s = withFog((s) =>
      fog(s, { startMinute: 200, endMinute: 300, effect: { type: "closure" } }),
    );
    const t = routeTimeline(s, shipment(s, "SHP-1"));
    expect(t.arriveMinute).toBe(600);
    expect(t.holds).toEqual([]);
    const p200 = positionAt(t, 200);
    const p250 = positionAt(t, 250);
    expect(p250).toMatchObject({ stranded: true });
    expect(p250.lngLat).toEqual(p200.lngLat);
    expect(vehiclePositions(s, 250).get("TRK-1")).toMatchObject({
      edgeId: "E-B-KNL",
      stranded: true,
    });
  });
});

describe("settling under fog", () => {
  it("delivers at the revised minute, exactly once", () => {
    const s = withFog((s) => fog(s, { startMinute: 180, endMinute: 420 }));
    const at600 = advanceTo(s, 600).snapshot;
    expect(shipment(at600, "SHP-1").status).toBe("in-transit");
    const done = advanceTo(at600, 700);
    expect(done.events.filter((e) => e.kind === "arrived")).toEqual([
      expect.objectContaining({ shipmentId: "SHP-1", minute: 644 }),
    ]);
    expect(advanceTo(done.snapshot, 900).events).toEqual([]);
    expect(impact(done.snapshot, "ORD-1")).toMatchObject({
      revisedEta: 644,
      delivered: true,
      status: "late",
      minutesLate: 104,
    });
  });

  it("validates disruption references", () => {
    const s = withFog((s) =>
      fog(s, {
        zoneId: "FOG-NOPE",
        edgeIds: ["E-NOPE"],
        injectedMinute: 300,
        startMinute: 200,
        endMinute: 400,
      }),
    );
    expect(validateNetwork(s).map((v) => v.rule)).toEqual([
      "unknown-reference",
      "unknown-reference",
      "disruption-invalid",
    ]);
  });
});

// ---- API, on the demo corridor ----

const corridor = (): NetworkSnapshot =>
  structuredClone(loadFixture("winter-corridor")!.snapshot);

const silent: Logger = { info: () => {}, error: () => {} };
const EVENT_ID = "6f9c1b2e-1111-4a2b-9c3d-000000000001";

async function setup() {
  let now = new Date("2026-12-18T00:30:00.000Z");
  const repo = new MemoryRunRepo(null);
  const api = createApi({ repo, logger: silent, now: () => now });
  const call = (method: string, path: string, body?: unknown) =>
    api.handle({
      method,
      path,
      requestId: "req",
      headers: token ? { "x-run-token": token } : {},
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  let token = "";
  const res = await call("POST", "/runs", { fixture: "winter-corridor" });
  const created = CreatedRunSchema.parse(JSON.parse(res.body));
  token = created.token;
  let view: RunView = created.run;
  const base = `/runs/${view.runId}`;
  const send = async (path: string, body: Record<string, unknown>) => {
    const r = await call("POST", base + path, {
      expectedVersion: view.stateVersion,
      ...body,
    });
    if (r.statusCode === 200) view = RunViewSchema.parse(JSON.parse(r.body));
    return r;
  };
  const injectFog = (body: Record<string, unknown> = {}) =>
    send("/events", {
      eventId: EVENT_ID,
      kind: "fog",
      zoneId: "FOG-YEW",
      startMinute: 60,
      endMinute: 300,
      effect: { type: "slowdown", speedPercent: 40 },
      ...body,
    });
  return {
    repo,
    call,
    base,
    send,
    injectFog,
    clock: (action: string, extra = {}) => send("/clock", { action, ...extra }),
    view: () => view,
    wait: (seconds: number) => (now = new Date(now.getTime() + seconds * 1000)),
  };
}

const code = (body: string) =>
  ApiErrorSchema.parse(JSON.parse(body)).error.code;

/** Plays the clock to a whole minute at 60 min/s, then pauses. */
async function playTo(t: Awaited<ReturnType<typeof setup>>, minute: number) {
  await t.clock("speed", { speed: 60 });
  await t.clock("play");
  t.wait((minute - t.view().settledMinute) / 60);
  await t.clock("pause");
}

describe("POST /runs/{id}/events", () => {
  it("adds fog, resolves its roads and records it", async () => {
    const t = await setup();
    await playTo(t, 60);
    const v1 = t.view().stateVersion;
    const r = await t.injectFog();
    expect(r.statusCode).toBe(200);
    const v = t.view();
    expect(v.stateVersion).toBe(v1 + 1);
    expect(v.snapshot.disruptions).toEqual([
      expect.objectContaining({
        id: EVENT_ID,
        zoneId: "FOG-YEW",
        edgeIds: ["E-JWR-MTR", "E-MTR-B"],
        injectedMinute: 60,
        startMinute: 60,
        endMinute: 300,
      }),
    ]);
    expect(v.events.at(-1)).toMatchObject({
      kind: "fog",
      minute: 60,
      disruptionId: EVENT_ID,
    });
    // TRK-1 is still short of the Yamuna Expressway belt, so the fog makes it late.
    const ord1 = impact(v.snapshot, "ORD-1");
    expect(ord1.revisedEta).toBeGreaterThan(ord1.originalEta);
    expect(ord1.status).toBe("threatened");
  });

  it("fog starting now on a paused clock is in force at once", async () => {
    const t = await setup();
    await t.clock("play");
    t.wait(18.35); // minute 183.5 at 10 min/s; pause rests on 184
    await t.clock("pause");
    await t.injectFog({ startMinute: 184 });
    const d = t.view().snapshot.disruptions[0]!;
    expect(d).toMatchObject({ injectedMinute: 184, startMinute: 184 });
  });

  it("a duplicate event ID has no extra effect", async () => {
    const t = await setup();
    await playTo(t, 60);
    await t.injectFog();
    const after = t.view();
    // A retry carries the version it was first sent with.
    const retry = await t.call("POST", `${t.base}/events`, {
      eventId: EVENT_ID,
      kind: "fog",
      zoneId: "FOG-YEW",
      startMinute: 60,
      endMinute: 300,
      effect: { type: "slowdown", speedPercent: 40 },
      expectedVersion: after.stateVersion - 1,
    });
    expect(retry.statusCode).toBe(200);
    const again = RunViewSchema.parse(JSON.parse(retry.body));
    expect(again.stateVersion).toBe(after.stateVersion);
    expect(again.snapshot.disruptions).toHaveLength(1);
    expect(again.events).toEqual(after.events);
  });

  it("refuses an event ID reused for different fog", async () => {
    const t = await setup();
    await t.injectFog({ startMinute: 0 });
    const r = await t.injectFog({ startMinute: 0, zoneId: "FOG-ELK" });
    expect(r.statusCode).toBe(409);
    expect(code(r.body)).toBe("conflict");
  });

  it("refuses a stale version", async () => {
    const t = await setup();
    const r = await t.call("POST", `${t.base}/events`, {
      eventId: EVENT_ID,
      kind: "fog",
      zoneId: "FOG-YEW",
      startMinute: 0,
      endMinute: 60,
      effect: { type: "closure" },
      expectedVersion: 99,
    });
    expect(r.statusCode).toBe(409);
  });

  it("never starts fog in the past and keeps completed stops", async () => {
    const t = await setup();
    await playTo(t, 600);
    const delivered = shipment(t.view().snapshot, "SHP-2");
    expect(delivered).toMatchObject({
      status: "delivered",
      deliveredMinute: arrival(corridor(), "SHP-2"),
    });
    const r = await t.injectFog({ startMinute: 100, endMinute: 700 });
    expect(r.statusCode).toBe(200);
    const v = t.view();
    expect(v.snapshot.disruptions[0]!.startMinute).toBe(600);
    expect(shipment(v.snapshot, "SHP-2")).toEqual(delivered);
    expect(impact(v.snapshot, "ORD-2").status).toBe("on-time");
    // TRK-1 left the belt hours ago: fog behind it changes nothing.
    expect(impact(v.snapshot, "ORD-1").delayMinutes).toBe(0);
  });

  it("rejects fog that is already over, unknown zones and bad bodies", async () => {
    const t = await setup();
    await playTo(t, 300);
    const over = await t.injectFog({ startMinute: 100, endMinute: 250 });
    expect(over.statusCode).toBe(400);
    const zone = await t.injectFog({ zoneId: "FOG-MARS" });
    expect(zone.statusCode).toBe(400);
    const bad = await t.injectFog({
      effect: { type: "slowdown", speedPercent: 100 },
    });
    expect(bad.statusCode).toBe(400);
    const backwards = await t.injectFog({ startMinute: 500, endMinute: 400 });
    expect(backwards.statusCode).toBe(400);
    expect(t.view().snapshot.disruptions).toEqual([]);
  });

  it("settles movement before adding fog, so nothing is replayed", async () => {
    const t = await setup();
    await t.clock("speed", { speed: 60 });
    await t.clock("play");
    t.wait(10); // minute 600, still running
    await t.injectFog({ startMinute: 200, endMinute: 700 });
    const v = t.view();
    expect(v.settledMinute).toBe(600);
    expect(v.clock.running).toBe(true);
    expect(v.snapshot.disruptions[0]!.startMinute).toBe(600);
    expect(
      v.events.filter((e) => e.kind === "arrived").map((e) => e.shipmentId),
    ).toEqual(["SHP-2"]);
  });

  it("reset clears the fog", async () => {
    const t = await setup();
    await t.injectFog({ startMinute: 0 });
    await t.clock("reset");
    expect(t.view().snapshot.disruptions).toEqual([]);
    expect(arrival(t.view().snapshot, "SHP-1")).toBe(
      arrival(corridor(), "SHP-1"),
    );
  });

  it("stores and reloads disruptions", async () => {
    const t = await setup();
    await t.injectFog({ startMinute: 0 });
    const stored = (await t.repo.getRun(t.view().runId))!;
    const items = runToItems(stored);
    expect(items.map((i) => i.SK)).toContain(`DISRUPTION#${EVENT_ID}`);
    expect(itemsToRun(stored.meta.runId, items)).toEqual(stored);
  });
});
