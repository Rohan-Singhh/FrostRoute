import { describe, expect, it } from "vitest";
import {
  ApprovalResultSchema,
  CreatedRunSchema,
  PlanProposalSchema,
  RunViewSchema,
} from "../../packages/contracts/src/index";
import { createApi, type Logger } from "../../apps/api/src/app";
import { MemoryRunRepo } from "../../apps/api/src/storage/runRepo";

/**
 * POST /runs/{id}/events for the winter events beyond fog: a pile-up, the
 * fog-season speed limit and a truck breakdown, through the same router the
 * Lambda and the dev server use.
 */

function setup() {
  let now = new Date("2026-12-18T00:30:00.000Z");
  const repo = new MemoryRunRepo(null);
  const logger: Logger = { info: () => {}, error: () => {} };
  let plan = 0;
  const api = createApi({
    repo,
    logger,
    now: () => now,
    newPlanId: () =>
      `00000000-0000-4000-8000-${String(++plan).padStart(12, "0")}`,
  });
  let n = 0;
  const call = (
    method: string,
    path: string,
    init: { body?: unknown; token?: string } = {},
  ) =>
    api.handle({
      method,
      path,
      requestId: `req-${++n}`,
      headers: init.token ? { "x-run-token": init.token } : {},
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  const newRun = async () => {
    const created = CreatedRunSchema.parse(
      JSON.parse(
        (await call("POST", "/runs", { body: { fixture: "winter-corridor" } }))
          .body,
      ),
    );
    return { token: created.token, path: `/runs/${created.run.runId}` };
  };
  /** Plays the clock to a minute (10 simulated minutes a second) and waits there. */
  const playTo = async (
    path: string,
    token: string,
    untilMinute: number,
    expectedVersion: number,
  ) => {
    const res = await call("POST", `${path}/clock`, {
      token,
      body: { action: "play", untilMinute, expectedVersion },
    });
    expect(res.statusCode).toBe(200);
    now = new Date(now.getTime() + untilMinute * 100 + 1_000);
    return RunViewSchema.parse(JSON.parse(res.body));
  };
  const plansAt = async (path: string, token: string, version: number) => {
    const res = await call("POST", `${path}/plans`, {
      token,
      body: { expectedVersion: version },
    });
    expect(res.statusCode).toBe(201);
    return PlanProposalSchema.parse(JSON.parse(res.body));
  };
  return { call, newRun, playTo, plansAt };
}

const strategiesOf = (p: {
  orders: { comparison: { options: { strategy: string }[] } }[];
}) => p.orders.flatMap((o) => o.comparison.options.map((x) => x.strategy));

const id = (n: number) =>
  `22222222-2222-4222-8222-${String(n).padStart(12, "0")}`;

describe("winter events", () => {
  it("closes a belt for a pile-up, recorded as an accident", async () => {
    const { call, newRun } = setup();
    const { token, path } = await newRun();
    const res = await call("POST", `${path}/events`, {
      token,
      body: {
        eventId: id(1),
        kind: "accident",
        zoneId: "FOG-AGE",
        startMinute: 0,
        endMinute: 120,
        effect: { type: "closure" },
        expectedVersion: 1,
      },
    });
    expect(res.statusCode).toBe(200);
    const run = RunViewSchema.parse(JSON.parse(res.body));
    expect(run.snapshot.disruptions[0]).toMatchObject({
      kind: "accident",
      zoneId: "FOG-AGE",
      effect: { type: "closure" },
    });
    expect(run.events.at(-1)!.kind).toBe("accident");
  });

  it("applies the Agra–Lucknow truck limit, and refuses one that changes nothing", async () => {
    const { call, newRun } = setup();
    const { token, path } = await newRun();
    const ok = await call("POST", `${path}/events`, {
      token,
      body: {
        eventId: id(2),
        kind: "speed-limit",
        ruleId: "upeida-agra-lucknow",
        expectedVersion: 1,
      },
    });
    expect(ok.statusCode).toBe(200);
    const run = RunViewSchema.parse(JSON.parse(ok.body));
    expect(run.snapshot.disruptions[0]).toMatchObject({
      kind: "speed-limit",
      edgeIds: ["E-B-H", "E-H-KNJ", "E-KNJ-LKO"],
      effect: { type: "slowdown", speedPercent: 90 },
    });
    const yamuna = await call("POST", `${path}/events`, {
      token,
      body: {
        eventId: id(3),
        kind: "speed-limit",
        ruleId: "yeida-yamuna",
        expectedVersion: 2,
      },
    });
    expect(yamuna.statusCode).toBe(400);
    expect(yamuna.body).toMatch(/changes nothing/);
  });

  it("breaks a truck down on reaching a place ahead, and plans a rescue only once it has", async () => {
    const { call, newRun, playTo, plansAt } = setup();
    const { token, path } = await newRun();
    const body = {
      eventId: id(4),
      kind: "breakdown",
      vehicleId: "TRK-1",
      nodeId: "J-JWR",
      cause: "tyre-burst",
      expectedVersion: 1,
    };
    const res = await call("POST", `${path}/events`, { token, body });
    expect(res.statusCode).toBe(200);
    const run = RunViewSchema.parse(JSON.parse(res.body));
    const d = run.snapshot.disruptions[0]!;
    expect(d).toMatchObject({ kind: "breakdown", nodeId: "J-JWR" });
    expect(d.endMinute - d.startMinute).toBe(150);
    // A retry is the same event; a second breakdown of the same truck is not.
    expect(
      (await call("POST", `${path}/events`, { token, body })).statusCode,
    ).toBe(200);
    const again = await call("POST", `${path}/events`, {
      token,
      body: { ...body, eventId: id(5), expectedVersion: 2 },
    });
    expect(again.statusCode).toBe(400);
    // Before it happens nobody knows of it: no order is at risk, so there
    // is nothing to rescue.
    const before = await plansAt(path, token, 2);
    expect(before.minute).toBe(0);
    expect(before.orders).toEqual([]);
    await playTo(path, token, d.startMinute - 1, 2);
    const justBefore = await plansAt(path, token, 3);
    expect(justBefore.minute).toBe(d.startMinute - 1);
    expect(justBefore.orders).toEqual([]);
    // At the minute it happens, the rescue appears.
    await playTo(path, token, d.startMinute, 3);
    const after = await plansAt(path, token, 4);
    expect(after.minute).toBe(d.startMinute);
    expect(strategiesOf(after)).toEqual(
      expect.arrayContaining(["wait", "rescue"]),
    );
  });

  it("with a pile-up at 05:00 and a breakdown later, plans for the pile-up first, then for the breakdown", async () => {
    const { call, newRun, playTo, plansAt } = setup();
    const { token, path } = await newRun();
    const pileUp = await call("POST", `${path}/events`, {
      token,
      body: {
        eventId: id(7),
        kind: "accident",
        zoneId: "FOG-YEW",
        startMinute: 0,
        endMinute: 240,
        effect: { type: "closure" },
        expectedVersion: 1,
      },
    });
    expect(pileUp.statusCode).toBe(200);
    const broke = await call("POST", `${path}/events`, {
      token,
      body: {
        eventId: id(8),
        kind: "breakdown",
        vehicleId: "TRK-1",
        nodeId: "J-JWR",
        cause: "tyre-burst",
        expectedVersion: 2,
      },
    });
    expect(broke.statusCode).toBe(200);
    const d = RunViewSchema.parse(
      JSON.parse(broke.body),
    ).snapshot.disruptions.find((x) => x.kind === "breakdown")!;
    // At 05:00 the plans know only the pile-up: no rescue, no recovery of a
    // broken-down load.
    const first = await plansAt(path, token, 3);
    expect(strategiesOf(first)).toContain("wait");
    expect(strategiesOf(first)).not.toContain("rescue");
    expect(strategiesOf(first)).not.toContain("recover");
    const approve = (
      planId: string,
      optionId: string,
      v: number,
      key: number,
    ) =>
      call("POST", `${path}/plans/${planId}/approve`, {
        token,
        body: { idempotencyKey: id(key), optionId, expectedVersion: v },
      });
    // Wait for the road to reopen: approved with what is known at 05:00.
    const wait = first.orders[0]!.comparison.options.find(
      (o) => o.strategy === "wait",
    )!;
    const res = await approve(first.planId, wait.id, 3, 9);
    expect(res.statusCode).toBe(200);
    const approved = ApprovalResultSchema.parse(JSON.parse(res.body)).run;
    // The breakdown is still in the run: approving never removes it.
    expect(approved.snapshot.disruptions.map((x) => x.id)).toContain(d.id);
    const stored = await call("GET", path, { token });
    expect(
      RunViewSchema.parse(JSON.parse(stored.body)).snapshot.disruptions.map(
        (x) => x.id,
      ),
    ).toContain(d.id);
    // When the tyre bursts, there is a rescue to choose, and approving it works.
    const at = await playTo(path, token, d.startMinute, approved.stateVersion);
    const next = await plansAt(path, token, at.stateVersion);
    expect(next.minute).toBe(d.startMinute);
    const rescue = next.orders[0]!.comparison.options.find(
      (o) => o.strategy === "rescue" && o.feasible,
    )!;
    expect(rescue).toBeDefined();
    const ok = await approve(next.planId, rescue.id, at.stateVersion, 10);
    expect(ok.statusCode).toBe(200);
    expect(
      ApprovalResultSchema.parse(
        JSON.parse(ok.body),
      ).run.snapshot.disruptions.map((x) => x.id),
    ).toContain(d.id);
    // The same request again is answered from the receipt, not applied twice.
    const replay = await approve(next.planId, rescue.id, at.stateVersion, 10);
    expect(replay.statusCode).toBe(200);
    expect(
      ApprovalResultSchema.parse(JSON.parse(replay.body)).run.stateVersion,
    ).toBe(at.stateVersion + 1);
  });

  it("refuses a breakdown at a place the truck has passed or will not reach", async () => {
    const { call, newRun } = setup();
    const { token, path } = await newRun();
    const res = await call("POST", `${path}/events`, {
      token,
      body: {
        eventId: id(6),
        kind: "breakdown",
        vehicleId: "TRK-1",
        nodeId: "J-MBD",
        cause: "battery",
        expectedVersion: 1,
      },
    });
    expect(res.statusCode).toBe(400);
  });
});
