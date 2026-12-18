import { describe, expect, it } from "vitest";
import {
  ApiErrorSchema,
  CreatedRunSchema,
  RunViewSchema,
  type RunView,
} from "../../packages/contracts/src/index";
import {
  arrivalMinutes,
  clockMoving,
  simMinuteAt,
} from "../../packages/engine/src/index";
import { createApi, type Logger } from "../../apps/api/src/app";
import { loadFixture } from "../../apps/api/src/fixtures";
import { MemoryRunRepo } from "../../apps/api/src/storage/runRepo";
import { MAX_RUN_EVENTS } from "../../apps/api/src/routes/runs";

const silent: Logger = { info: () => {}, error: () => {} };

// When the demo corridor's shipments depart and arrive with no fog.
const corridor = loadFixture("winter-corridor")!.snapshot;
const arrives = arrivalMinutes(corridor);
const departs = (id: string) =>
  corridor.shipments.find((x) => x.id === id)!.departMinute;

async function setup() {
  let now = new Date("2026-12-18T00:30:00.000Z");
  const repo = new MemoryRunRepo(null);
  const api = createApi({ repo, logger: silent, now: () => now });
  const call = (method: string, path: string, token?: string, body?: unknown) =>
    api.handle({
      method,
      path,
      requestId: "req",
      headers: token ? { "x-run-token": token } : {},
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const res = await call("POST", "/runs", undefined, {
    fixture: "winter-corridor",
  });
  const { token, run } = CreatedRunSchema.parse(JSON.parse(res.body));
  let view: RunView = run;
  const command = async (body: Record<string, unknown>, as = token) => {
    const r = await call("POST", `/runs/${run.runId}/clock`, as, {
      expectedVersion: view.stateVersion,
      ...body,
    });
    if (r.statusCode === 200) view = RunViewSchema.parse(JSON.parse(r.body));
    return r;
  };
  const read = async () => {
    const r = await call("GET", `/runs/${run.runId}`, token);
    return RunViewSchema.parse(JSON.parse(r.body));
  };
  return {
    repo,
    call,
    command,
    read,
    token,
    runId: run.runId,
    view: () => view,
    /** Wall-clock seconds pass. */
    wait: (seconds: number) => (now = new Date(now.getTime() + seconds * 1000)),
    nowMs: () => now.getTime(),
  };
}

const code = (body: string) =>
  ApiErrorSchema.parse(JSON.parse(body)).error.code;
const movement = (v: RunView) =>
  v.events
    .filter((e) => e.kind === "departed" || e.kind === "arrived")
    .map((e) => `${e.kind}:${e.shipmentId}:${e.minute}`);

describe("POST /runs/{id}/clock", () => {
  it("pause rests on a whole minute, rounding up", async () => {
    const t = await setup();
    await t.command({ action: "play" });
    t.wait(6.05); // minute 60.5 at 10 min/s
    await t.command({ action: "pause" });
    expect(t.view().clock).toMatchObject({ anchorMinute: 61, running: false });
    expect(t.view().settledMinute).toBe(61);
    expect(t.view().events.at(-1)).toMatchObject({ kind: "pause", minute: 61 });
  });

  it("starts paused at minute 0 with the default speed", async () => {
    const t = await setup();
    expect(t.view().clock).toMatchObject({
      anchorMinute: 0,
      speed: 10,
      running: false,
    });
    expect(t.view().settledMinute).toBe(0);
    expect(t.view().events).toEqual([]);
  });

  it("play runs the clock without writing while it runs; pause freezes it", async () => {
    const t = await setup();
    expect((await t.command({ action: "play" })).statusCode).toBe(200);
    expect(t.view().stateVersion).toBe(2);
    t.wait(12); // 12 s at 10 min/s = minute 120
    const mid = await t.read();
    expect(mid.stateVersion).toBe(2);
    expect(simMinuteAt(mid.clock, t.nowMs())).toBe(120);

    await t.command({ action: "pause" });
    expect(t.view().clock).toMatchObject({ running: false, anchorMinute: 120 });
    t.wait(60);
    const frozen = await t.read();
    expect(simMinuteAt(frozen.clock, t.nowMs())).toBe(120);
  });

  it("a refresh returns the same clock, so positions are preserved", async () => {
    const t = await setup();
    await t.command({ action: "play" });
    t.wait(20);
    const a = await t.read();
    const b = await t.read();
    expect(b.clock).toEqual(a.clock);
    expect(simMinuteAt(b.clock, t.nowMs())).toBe(200);
  });

  it("settles movement at each command, recording scheduled minutes", async () => {
    const t = await setup();
    await t.command({ action: "play" });
    t.wait(60); // minute 600: SHP-2 has gone to Jaipur, SHP-1 is still driving
    await t.command({ action: "pause" });
    const v = t.view();
    expect(v.settledMinute).toBe(600);
    expect(arrives.get("SHP-2")).toBeLessThan(600);
    expect(arrives.get("SHP-1")).toBeGreaterThan(600);
    expect(movement(v)).toEqual([
      `departed:SHP-2:${departs("SHP-2")}`,
      `arrived:SHP-2:${arrives.get("SHP-2")}`,
    ]);
    expect(v.inventory[0]).toMatchObject({
      reserved: 0,
      inTransit: 100,
      delivered: 60,
      total: 810,
    });
  });

  it("changes delivered stock once across many commands", async () => {
    const t = await setup();
    await t.command({ action: "play" });
    t.wait(60); // minute 600
    await t.command({ action: "pause" });
    await t.command({ action: "play" });
    t.wait(5);
    await t.command({ action: "speed", speed: 60 });
    t.wait(5);
    await t.command({ action: "pause" });
    const v = await t.read();
    // Minute 950 by now: both delivered, each recorded once.
    expect(movement(v)).toEqual([
      `departed:SHP-2:${departs("SHP-2")}`,
      `arrived:SHP-2:${arrives.get("SHP-2")}`,
      `arrived:SHP-1:${arrives.get("SHP-1")}`,
    ]);
    expect(v.inventory[0]).toMatchObject({ delivered: 160, total: 810 });
  });

  it("re-anchors on a speed change so the minute does not jump", async () => {
    const t = await setup();
    await t.command({ action: "play" });
    t.wait(3); // minute 30
    await t.command({ action: "speed", speed: 1 });
    expect(t.view().clock).toMatchObject({ anchorMinute: 30, speed: 1 });
    t.wait(10);
    expect(simMinuteAt(t.view().clock, t.nowMs())).toBe(40);
    expect(t.view().events.at(-1)).toMatchObject({ kind: "speed", speed: 1 });
  });

  it("reset restores the fixture, and a replay gives the same arrival times", async () => {
    const t = await setup();
    await t.command({ action: "play" });
    t.wait(70);
    await t.command({ action: "pause" });
    const first = movement(t.view());

    await t.command({ action: "reset" });
    const reset = t.view();
    expect(reset.settledMinute).toBe(0);
    expect(reset.clock).toMatchObject({ anchorMinute: 0, running: false });
    expect(reset.inventory[0]).toMatchObject({
      available: 650,
      reserved: 60,
      inTransit: 100,
      delivered: 0,
    });
    expect(reset.snapshot.shipments.map((x) => x.status)).toEqual([
      "in-transit",
      "planned",
    ]);

    // Replay at a different speed and in different steps.
    await t.command({ action: "speed", speed: 30 });
    await t.command({ action: "play" });
    t.wait(9);
    await t.command({ action: "pause" });
    await t.command({ action: "play" });
    t.wait(15);
    await t.command({ action: "pause" });
    const all = movement(t.view());
    expect(all.slice(first.length)).toEqual(first);
  });

  it("treats a repeated command as a no-op without a write", async () => {
    const t = await setup();
    await t.command({ action: "pause" });
    expect(t.view().stateVersion).toBe(1);
    await t.command({ action: "play" });
    await t.command({ action: "play" });
    expect(t.view().stateVersion).toBe(2);
    await t.command({ action: "speed", speed: 10 });
    expect(t.view().stateVersion).toBe(2);
  });

  it("plays until a minute and stops there exactly, then plays on when asked", async () => {
    const t = await setup();
    await t.command({ action: "speed", speed: 60 });
    await t.command({ action: "play", untilMinute: 93 });
    t.wait(30); // 30 s at 60 min/s would be minute 1800
    const held = (await t.read()).clock;
    expect(simMinuteAt(held, t.nowMs())).toBe(93);
    expect(clockMoving(held, t.nowMs())).toBe(false);
    // The same stop again changes nothing; a later stop moves on from 93.
    const v = t.view().stateVersion;
    await t.command({ action: "play", untilMinute: 93 });
    expect(t.view().stateVersion).toBe(v);
    await t.command({ action: "play", untilMinute: 120 });
    t.wait(10);
    expect(simMinuteAt((await t.read()).clock, t.nowMs())).toBe(120);
    // Pause rests there and forgets the stop; play then runs freely.
    await t.command({ action: "pause" });
    expect((await t.read()).clock.untilMinute).toBeUndefined();
    await t.command({ action: "play" });
    t.wait(1);
    expect(simMinuteAt((await t.read()).clock, t.nowMs())).toBe(180);
  });

  it("stops at the end of the day and refuses to play past it", async () => {
    const t = await setup();
    await t.command({ action: "speed", speed: 60 });
    await t.command({ action: "play" });
    t.wait(1000);
    expect(simMinuteAt((await t.read()).clock, t.nowMs())).toBe(1440);
    await t.command({ action: "pause" });
    const ended = t.view().stateVersion;
    await t.command({ action: "play" });
    expect(t.view().stateVersion).toBe(ended);
  });

  it("rejects a stale version with 409 conflict", async () => {
    const t = await setup();
    await t.command({ action: "play" });
    const r = await t.call("POST", `/runs/${t.runId}/clock`, t.token, {
      action: "pause",
      expectedVersion: 1,
    });
    expect(r.statusCode).toBe(409);
    expect(code(r.body)).toBe("conflict");
  });

  it("maps a lost write race to 409 conflict", async () => {
    const t = await setup();
    const original = t.repo.saveRun.bind(t.repo);
    // Another request writes between our read and our write.
    t.repo.saveRun = async (previous, next) => {
      await original(previous, { ...next, meta: { ...next.meta } });
      return original(previous, next);
    };
    const r = await t.command({ action: "play" });
    expect(r.statusCode).toBe(409);
  });

  it("validates the command and requires the run token", async () => {
    const t = await setup();
    const path = `/runs/${t.runId}/clock`;
    const bad = [
      { action: "rewind", expectedVersion: 1 },
      { action: "speed", speed: 7, expectedVersion: 1 },
      { action: "play" },
      { action: "play", expectedVersion: 1, extra: true },
    ];
    for (const body of bad) {
      const r = await t.call("POST", path, t.token, body);
      expect(r.statusCode, JSON.stringify(body)).toBe(400);
    }
    const play = { action: "play", expectedVersion: 1 };
    expect((await t.call("POST", path, undefined, play)).statusCode).toBe(401);
    expect((await t.call("POST", path, "x".repeat(43), play)).statusCode).toBe(
      403,
    );
    expect((await t.call("GET", path, t.token)).statusCode).toBe(405);
  });

  it("refuses commands once the run's event limit is reached", async () => {
    const t = await setup();
    const stored = (await t.repo.getRun(t.runId))!;
    await t.repo.saveRun(stored, {
      ...stored,
      meta: {
        ...stored.meta,
        stateVersion: 2,
        eventSeq: MAX_RUN_EVENTS,
      },
    });
    const r = await t.call("POST", `/runs/${t.runId}/clock`, t.token, {
      action: "play",
      expectedVersion: 2,
    });
    expect(r.statusCode).toBe(429);
  });
});
