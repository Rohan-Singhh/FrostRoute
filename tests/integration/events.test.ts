import { describe, expect, it } from "vitest";
import {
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
  const now = new Date("2026-12-18T00:30:00.000Z");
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
  return { call, newRun };
}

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

  it("breaks a truck down on reaching a place ahead, and plans a rescue for it", async () => {
    const { call, newRun } = setup();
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
    const plans = await call("POST", `${path}/plans`, {
      token,
      body: { expectedVersion: 2 },
    });
    expect(plans.statusCode).toBe(201);
    const proposal = PlanProposalSchema.parse(JSON.parse(plans.body));
    const strategies = proposal.orders[0]!.comparison.options.map(
      (o) => o.strategy,
    );
    expect(strategies).toEqual(expect.arrayContaining(["wait", "rescue"]));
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
