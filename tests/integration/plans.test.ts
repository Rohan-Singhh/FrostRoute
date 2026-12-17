import { describe, expect, it } from "vitest";
import {
  ApiErrorSchema,
  CreatedRunSchema,
  PlanProposalSchema,
  RunViewSchema,
  type PlanProposal,
} from "../../packages/contracts/src/index";
import { createApi, type Logger } from "../../apps/api/src/app";
import { MemoryRunRepo } from "../../apps/api/src/storage/runRepo";

/**
 * POST /runs/{id}/plans on the demo corridor, through the same router the
 * Lambda and the dev server use. Asserts relationships, not rupees.
 */

function setup() {
  let now = new Date("2026-12-18T00:30:00.000Z");
  const repo = new MemoryRunRepo(null);
  const logs: Record<string, unknown>[] = [];
  const logger: Logger = { info: (e) => logs.push(e), error: () => {} };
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
      body:
        init.body === undefined
          ? undefined
          : typeof init.body === "string"
            ? init.body
            : JSON.stringify(init.body),
    });
  /** A run with Agra–Etawah closed from the start, paused at minute 60. */
  const foggedRun = async () => {
    const created = CreatedRunSchema.parse(
      JSON.parse(
        (await call("POST", "/runs", { body: { fixture: "winter-corridor" } }))
          .body,
      ),
    );
    const { token } = created;
    const path = `/runs/${created.run.runId}`;
    const fog = await call("POST", `${path}/events`, {
      token,
      body: {
        eventId: "11111111-1111-4111-8111-111111111111",
        kind: "fog",
        zoneId: "FOG-AGE",
        startMinute: 0,
        endMinute: 400,
        effect: { type: "closure" },
        expectedVersion: 1,
      },
    });
    expect(fog.statusCode).toBe(200);
    await call("POST", `${path}/clock`, {
      token,
      body: { action: "play", expectedVersion: 2 },
    });
    now = new Date(now.getTime() + 6_000); // 60 simulated minutes at 10 a second
    const paused = await call("POST", `${path}/clock`, {
      token,
      body: { action: "pause", expectedVersion: 3 },
    });
    const run = RunViewSchema.parse(JSON.parse(paused.body));
    expect(run.settledMinute).toBe(60);
    return { token, path, run };
  };
  return {
    repo,
    call,
    logs,
    foggedRun,
    advance: (ms: number) => (now = new Date(now.getTime() + ms)),
  };
}

const proposalOf = (body: string): PlanProposal =>
  PlanProposalSchema.parse(JSON.parse(body));
const errorCode = (body: string) =>
  ApiErrorSchema.parse(JSON.parse(body)).error.code;
/** What a ranking is: per order, the plan IDs in order, and the recommendation. */
const ranking = (p: PlanProposal) =>
  p.orders.map((o) => ({
    orderId: o.comparison.orderId,
    ids: o.comparison.options.map((x) => x.id),
    recommended: o.comparison.recommendedId,
  }));

describe("POST /runs/{id}/plans", () => {
  it("ranks every plan for the order at risk from one frozen copy, and stores the proposal", async () => {
    const { call, repo, foggedRun, logs } = setup();
    const { token, path, run } = await foggedRun();
    const res = await call("POST", `${path}/plans`, {
      token,
      body: { expectedVersion: run.stateVersion },
    });
    expect(res.statusCode).toBe(201);
    const p = proposalOf(res.body);
    expect(p.runId).toBe(run.runId);
    expect(p.stateVersion).toBe(run.stateVersion);
    expect(p.minute).toBe(60);
    expect(p.requestId).toBe(res.headers["x-request-id"]);
    expect(Date.parse(p.expiresAt) - Date.parse(p.createdAt)).toBe(15 * 60_000);
    expect(p.penalties).toEqual([]);

    const [hospital] = p.orders;
    expect(p.orders).toHaveLength(1);
    expect(hospital!.comparison.orderId).toBe("ORD-1");
    // Every kind of plan was evaluated: waiting, detours, warehouses, and the
    // two that do not apply here say why.
    const kinds = new Set(hospital!.comparison.options.map((o) => o.strategy));
    expect(kinds).toEqual(new Set(["wait", "detour", "substitute"]));
    expect(
      hospital!.comparison.notOffered.map((n) => n.strategy).sort(),
    ).toEqual(["pickup", "split"]);
    expect(p.evaluated).toBe(hospital!.comparison.options.length);
    // Waiting is the baseline; the substitution's saving against it is not
    // definitive, because its handling and vehicle costs are unknown.
    expect(hospital!.baselineId).toBe("wait:SHP-1");
    const sub = hospital!.againstBaseline.find(
      (b) => b.optionId === "substitute:SHP-1:WH-B:WH-D",
    );
    expect(sub?.definitive).toBe(false);
    expect(hospital!.comparison.partial).toBe(true);
    // B stores the original load while D supplies C.
    const subStops = hospital!.stops.find(
      (s) => s.optionId === "substitute:SHP-1:WH-B:WH-D",
    )!.stops;
    expect(subStops.map((s) => [s.vehicleId, s.action, s.nodeId])).toEqual([
      ["TRK-1", "store", "WH-B"],
      ["TRK-2", "load", "WH-D"],
      ["TRK-2", "deliver", "CUST-C"],
    ]);
    // Every possible plan has a stock preview that keeps the 810 units.
    const feasible = hospital!.comparison.options.filter((o) => o.feasible);
    expect(hospital!.previews.map((x) => x.optionId)).toEqual(
      feasible.map((o) => o.id),
    );
    for (const preview of hospital!.previews) {
      expect(preview.totalUnits).toEqual({ before: 810, after: 810 });
    }
    expect(hospital!.review).toBeNull();

    await expect(repo.getPlan(run.runId, p.planId)).resolves.toEqual(p);
    expect(logs.find((l) => l.msg === "plans")).toMatchObject({
      requestId: p.requestId,
      planId: p.planId,
      runId: run.runId,
    });
    // A DynamoDB item holds at most 400 KB.
    expect(JSON.stringify(p).length).toBeLessThan(300_000);
  });

  it("changes nothing in the run: same version, same committed routes", async () => {
    const { call, foggedRun } = setup();
    const { token, path, run } = await foggedRun();
    await call("POST", `${path}/plans`, {
      token,
      body: { expectedVersion: run.stateVersion },
    });
    const after = RunViewSchema.parse(
      JSON.parse((await call("GET", path, { token })).body),
    );
    expect(after.stateVersion).toBe(run.stateVersion);
    expect(after.snapshot).toEqual(run.snapshot);
    expect(after.events).toEqual(run.events);
  });

  it("gives the same ranking for an identical request", async () => {
    const { call, foggedRun } = setup();
    const { token, path, run } = await foggedRun();
    const ask = async () =>
      proposalOf(
        (
          await call("POST", `${path}/plans`, {
            token,
            body: { expectedVersion: run.stateVersion },
          })
        ).body,
      );
    const first = await ask();
    const second = await ask();
    expect(second.planId).not.toBe(first.planId);
    expect(ranking(second)).toEqual(ranking(first));
    expect(second.orders).toEqual(first.orders);
  });

  it("lets a higher what-if penalty change the winner, without touching the order", async () => {
    const { call, foggedRun } = setup();
    const { token, path, run } = await foggedRun();
    const ask = async (penalties?: unknown) =>
      proposalOf(
        (
          await call("POST", `${path}/plans`, {
            token,
            body: { expectedVersion: run.stateVersion, penalties },
          })
        ).body,
      ).orders[0]!.comparison;
    const own = await ask();
    // Waiting is cheapest at the contract's Rs 500 an hour late...
    expect(own.recommendedId).toBe("wait:SHP-1");
    // ...but not once lateness costs Rs 5,000 an hour.
    const dear = await ask([{ orderId: "ORD-1", paisePerHour: 500_000 }]);
    expect(dear.recommendedId).not.toBe("wait:SHP-1");
    const winner = dear.options.find((o) => o.id === dear.recommendedId)!;
    expect(winner.arrivals[0]!.minutesLate).toBeLessThan(
      own.options.find((o) => o.id === "wait:SHP-1")!.arrivals[0]!.minutesLate,
    );
    const after = RunViewSchema.parse(
      JSON.parse((await call("GET", path, { token })).body),
    );
    expect(
      after.snapshot.orders.find((o) => o.id === "ORD-1")!
        .latePenaltyPaisePerHour,
    ).toBe(50_000);
  });

  it("returns no orders when nothing is at risk", async () => {
    const { call } = setup();
    const created = CreatedRunSchema.parse(
      JSON.parse(
        (await call("POST", "/runs", { body: { fixture: "winter-corridor" } }))
          .body,
      ),
    );
    const res = await call("POST", `/runs/${created.run.runId}/plans`, {
      token: created.token,
      body: { expectedVersion: 1 },
    });
    expect(res.statusCode).toBe(201);
    const p = proposalOf(res.body);
    expect(p.orders).toEqual([]);
    expect(p.evaluated).toBe(0);
  });

  it("refuses a stale version, a missing token, a bad body and an unknown order", async () => {
    const { call, foggedRun } = setup();
    const { token, path, run } = await foggedRun();
    const stale = await call("POST", `${path}/plans`, {
      token,
      body: { expectedVersion: run.stateVersion - 1 },
    });
    expect(stale.statusCode).toBe(409);
    expect(errorCode(stale.body)).toBe("conflict");
    const noToken = await call("POST", `${path}/plans`, {
      body: { expectedVersion: run.stateVersion },
    });
    expect(noToken.statusCode).toBe(401);
    for (const body of [
      "{",
      {},
      { expectedVersion: run.stateVersion, extra: true },
      {
        expectedVersion: run.stateVersion,
        penalties: [{ orderId: "ORD-1", paisePerHour: -1 }],
      },
      {
        expectedVersion: run.stateVersion,
        penalties: [
          { orderId: "ORD-1", paisePerHour: 1 },
          { orderId: "ORD-1", paisePerHour: 2 },
        ],
      },
    ]) {
      const res = await call("POST", `${path}/plans`, { token, body });
      expect(res.statusCode).toBe(400);
      expect(errorCode(res.body)).toBe("bad-request");
    }
    const unknown = await call("POST", `${path}/plans`, {
      token,
      body: {
        expectedVersion: run.stateVersion,
        penalties: [{ orderId: "ORD-9", paisePerHour: 1 }],
      },
    });
    expect(unknown.statusCode).toBe(400);
    expect(JSON.parse(unknown.body).error.message).toContain("ORD-9");
  });

  it("refuses to store plans for a run that changed meanwhile", async () => {
    const { call, repo, foggedRun } = setup();
    const { token, path, run } = await foggedRun();
    // Another request moves the run on between the read and the write.
    const original = repo.getRun.bind(repo);
    repo.getRun = async (id) => {
      repo.getRun = original;
      const read = await original(id);
      await call("POST", `${path}/clock`, {
        token,
        body: { action: "play", expectedVersion: run.stateVersion },
      });
      return read;
    };
    const res = await call("POST", `${path}/plans`, {
      token,
      body: { expectedVersion: run.stateVersion },
    });
    expect(res.statusCode).toBe(409);
  });

  it("answers the CORS preflight", async () => {
    const { call } = setup();
    const res = await call(
      "OPTIONS",
      "/runs/00000000-0000-4000-8000-000000000000/plans",
    );
    expect(res.statusCode).toBe(204);
    expect(res.headers.allow).toBe("POST, OPTIONS");
  });
});
