import { describe, expect, it } from "vitest";
import {
  ApiErrorSchema,
  ApprovalRefusalSchema,
  ApprovalResultSchema,
  CreatedRunSchema,
  PlanProposalSchema,
  RunViewSchema,
  type PlanProposal,
  type RunView,
} from "../../packages/contracts/src/index";
import { advanceTo, summarizeInventory } from "../../packages/engine/src/index";
import { createApi, type Logger } from "../../apps/api/src/app";
import { MemoryRunRepo } from "../../apps/api/src/storage/runRepo";

/**
 * POST /runs/{id}/plans/{planId}/approve on the demo corridor, through the
 * same router the Lambda and the dev server use, with in-memory storage.
 * The DynamoDB transaction itself is checked in tests/unit/commitPlan.test.ts.
 * Asserts relationships (who wins, what is reserved, what is refused), not rupees.
 */

const SUBSTITUTE = "substitute:SHP-1:WH-B:WH-D";
const key = (n: number) =>
  `22222222-2222-4222-8222-${String(n).padStart(12, "0")}`;
const eventKey = (n: number) =>
  `33333333-3333-4333-8333-${String(n).padStart(12, "0")}`;

function setup() {
  let now = new Date("2026-12-18T00:30:00.000Z");
  const repo = new MemoryRunRepo(null);
  const logs: Record<string, unknown>[] = [];
  const logger: Logger = { info: (e) => logs.push(e), error: () => {} };
  const api = createApi({ repo, logger, now: () => now });
  let n = 0;
  const call = async (
    method: string,
    path: string,
    init: { body?: unknown; token?: string } = {},
  ) => {
    const res = await api.handle({
      method,
      path,
      requestId: `req-${++n}`,
      headers: init.token ? { "x-run-token": init.token } : {},
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
    return {
      status: res.statusCode,
      requestId: res.headers["x-request-id"],
      json: JSON.parse(res.body || "null") as unknown,
    };
  };

  /** A run with Agra–Etawah closed from the start, paused at minute 60, and plans for it. */
  const atRisk = async () => {
    const created = CreatedRunSchema.parse(
      (await call("POST", "/runs", { body: { fixture: "winter-corridor" } }))
        .json,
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
    expect(fog.status).toBe(200);
    await call("POST", `${path}/clock`, {
      token,
      body: { action: "play", expectedVersion: 2 },
    });
    now = new Date(now.getTime() + 6_000); // 60 simulated minutes at 10 a second
    const paused = await call("POST", `${path}/clock`, {
      token,
      body: { action: "pause", expectedVersion: 3 },
    });
    const run = RunViewSchema.parse(paused.json);
    expect(run.settledMinute).toBe(60);
    return { token, path, run };
  };

  const plans = async (path: string, token: string, version: number) => {
    const res = await call("POST", `${path}/plans`, {
      token,
      body: { expectedVersion: version },
    });
    expect(res.status).toBe(201);
    return PlanProposalSchema.parse(res.json);
  };

  const approve = (
    path: string,
    token: string,
    proposal: PlanProposal,
    body: {
      idempotencyKey: string;
      optionId: string;
      expectedVersion: number;
      acceptedApprovals?: string[];
    },
  ) =>
    call("POST", `${path}/plans/${proposal.planId}/approve`, { token, body });

  const competingOrder = (
    path: string,
    token: string,
    units: number,
    expectedVersion: number,
    eventId = eventKey(units),
  ) =>
    call("POST", `${path}/events`, {
      token,
      body: {
        eventId,
        kind: "competing-order",
        warehouseId: "WH-D",
        skuId: "SKU-BLANKET",
        units,
        expectedVersion,
      },
    });

  const view = async (path: string, token: string) =>
    RunViewSchema.parse((await call("GET", path, { token })).json);

  return {
    repo,
    logs,
    call,
    atRisk,
    plans,
    approve,
    competingOrder,
    view,
    advance: (ms: number) => (now = new Date(now.getTime() + ms)),
  };
}

const stockAt = (run: RunView, warehouseId: string) =>
  run.snapshot.stock.find((r) => r.warehouseId === warehouseId)!;
const totalUnits = (run: RunView) =>
  summarizeInventory(run.snapshot).reduce((n, i) => n + i.total, 0);
const refusalOf = (json: unknown) => ApprovalRefusalSchema.parse(json);
const resultOf = (json: unknown) => ApprovalResultSchema.parse(json);

describe("POST /runs/{id}/plans/{planId}/approve", () => {
  it("applies a plan once: reserves the supplier's stock, saves the receipt and the audit event, and bumps the version", async () => {
    const t = setup();
    const { token, path, run } = await t.atRisk();
    const proposal = await t.plans(path, token, run.stateVersion);
    const res = await t.approve(path, token, proposal, {
      idempotencyKey: key(1),
      optionId: SUBSTITUTE,
      expectedVersion: run.stateVersion,
    });
    expect(res.status).toBe(200);
    const { receipt, replayed, run: after } = resultOf(res.json);
    expect(replayed).toBe(false);

    // The receipt names the request that approved it and the one that proposed it.
    expect(receipt).toMatchObject({
      receiptId: key(1),
      planId: proposal.planId,
      optionId: SUBSTITUTE,
      requestId: res.requestId,
      proposalRequestId: proposal.requestId,
      stateVersion: { before: run.stateVersion, after: run.stateVersion + 1 },
      minute: 60,
      orderIds: ["ORD-1"],
    });
    // Kanpur's units are set aside now; Agra's arrive later, as stored stock.
    expect(receipt.reservations).toEqual([
      {
        warehouseId: "WH-D",
        skuId: "SKU-BLANKET",
        units: 100,
        from: "available",
        to: "reserved",
      },
    ]);
    expect(receipt.onArrival).toEqual([
      {
        warehouseId: "WH-B",
        skuId: "SKU-BLANKET",
        units: 100,
        from: "in-transit",
        to: "stored",
      },
    ]);
    const before = stockAt(run, "WH-D");
    expect(stockAt(after, "WH-D")).toEqual({
      ...before,
      available: before.available - 100,
      reserved: before.reserved + 100,
    });
    expect(receipt.stock.map((r) => r.warehouseId)).toEqual(["WH-D"]);

    // The truck's load now ends at Agra; Kanpur's truck takes a new shipment.
    const shp1 = after.snapshot.shipments.find((x) => x.id === "SHP-1")!;
    expect(shp1).toMatchObject({
      destinationId: "WH-B",
      receiveAs: "stored",
      divertedFromOrderId: "ORD-1",
    });
    const supply = after.snapshot.shipments.find(
      (x) => x.id === receipt.shipmentIds.find((id) => id !== "SHP-1"),
    )!;
    expect(supply).toMatchObject({
      orderId: "ORD-1",
      originId: "WH-D",
      vehicleId: "TRK-2",
      status: "planned",
    });

    // Saved: the new version, the audit event and the receipt, read back.
    const saved = await t.view(path, token);
    expect(saved.stateVersion).toBe(run.stateVersion + 1);
    expect(saved.receipts).toEqual([receipt]);
    expect(saved.events.at(-1)).toMatchObject({
      kind: "approved",
      receiptId: key(1),
      planId: proposal.planId,
      optionId: SUBSTITUTE,
      requestId: res.requestId,
    });
    expect(totalUnits(saved)).toBe(810);
    const stored = await t.repo.getStoredPlan(run.runId, proposal.planId);
    expect(stored?.approval).toMatchObject({
      receiptId: key(1),
      optionId: SUBSTITUTE,
    });
    expect(t.logs.find((l) => l.msg === "plan approved")).toMatchObject({
      requestId: res.requestId,
      receiptId: key(1),
    });
  });

  it("moves reserved stock only when the truck departs and arrives, and keeps every unit", async () => {
    const t = setup();
    const { token, path, run } = await t.atRisk();
    const proposal = await t.plans(path, token, run.stateVersion);
    const res = await t.approve(path, token, proposal, {
      idempotencyKey: key(1),
      optionId: SUBSTITUTE,
      expectedVersion: run.stateVersion,
    });
    const after = resultOf(res.json).run;
    const supplyId = resultOf(res.json).receipt.shipmentIds.find(
      (id) => id !== "SHP-1",
    )!;
    let departed = false;
    let stored = false;
    for (let m = after.settledMinute; m <= 1440; m++) {
      const s = advanceTo(after.snapshot, m).snapshot;
      const [ledger] = summarizeInventory(s);
      expect(ledger!.total).toBe(810);
      const supply = s.shipments.find((x) => x.id === supplyId)!;
      const d = s.stock.find((r) => r.warehouseId === "WH-D")!;
      // Reserved until the supply truck leaves; then on the truck.
      if (supply.status === "planned") expect(d.reserved).toBe(100);
      else {
        departed = true;
        expect(d.reserved).toBe(0);
      }
      const b = s.stock.find((r) => r.warehouseId === "WH-B")!;
      const shp1 = s.shipments.find((x) => x.id === "SHP-1")!;
      // Stored at Agra exactly when the diverted truck has arrived there.
      expect(b.stored).toBe(shp1.status === "delivered" ? 100 : 0);
      stored ||= shp1.status === "delivered";
    }
    expect(departed && stored).toBe(true);
  });

  it("returns the original receipt for an identical retry and refuses a reused key", async () => {
    const t = setup();
    const { token, path, run } = await t.atRisk();
    const proposal = await t.plans(path, token, run.stateVersion);
    const body = {
      idempotencyKey: key(1),
      optionId: SUBSTITUTE,
      expectedVersion: run.stateVersion,
    };
    const first = resultOf((await t.approve(path, token, proposal, body)).json);
    const retry = await t.approve(path, token, proposal, body);
    expect(retry.status).toBe(200);
    const again = resultOf(retry.json);
    expect(again.replayed).toBe(true);
    expect(again.receipt).toEqual(first.receipt);
    expect(again.run.stateVersion).toBe(first.run.stateVersion);
    const saved = await t.view(path, token);
    expect(saved.receipts).toHaveLength(1);
    expect(saved.events.filter((e) => e.kind === "approved")).toHaveLength(1);

    const reused = await t.approve(path, token, proposal, {
      ...body,
      optionId: "wait:SHP-1",
    });
    expect(reused.status).toBe(409);
    expect(ApiErrorSchema.parse(reused.json).error.code).toBe("key-reused");
  });

  it("lets exactly one of two simultaneous approvals take the final 100 units at Kanpur", async () => {
    const t = setup();
    const { token, path, run } = await t.atRisk();
    // Another order first takes 50 of Kanpur's 150, leaving the final 100.
    const taken = await t.competingOrder(path, token, 50, run.stateVersion);
    expect(taken.status).toBe(200);
    const v = RunViewSchema.parse(taken.json).stateVersion;
    expect(stockAt(RunViewSchema.parse(taken.json), "WH-D").available).toBe(
      100,
    );
    // Two dispatchers compare and approve at the same moment.
    const [a, b] = await Promise.all([
      t.plans(path, token, v),
      t.plans(path, token, v),
    ]);
    const results = await Promise.all([
      t.approve(path, token, a!, {
        idempotencyKey: key(1),
        optionId: SUBSTITUTE,
        expectedVersion: v,
      }),
      t.approve(path, token, b!, {
        idempotencyKey: key(2),
        optionId: SUBSTITUTE,
        expectedVersion: v,
      }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const won = resultOf(results.find((r) => r.status === 200)!.json);
    const lost = refusalOf(results.find((r) => r.status === 409)!.json);
    // Both passed every check; the transaction's version condition decided.
    expect(lost.error.message).toMatch(/saved first/);
    // The loser wrote nothing and gets the run as saved plus fresh plans.
    expect(lost.run?.stateVersion).toBe(v + 1);
    expect(lost.fresh?.stateVersion).toBe(v + 1);
    const saved = await t.view(path, token);
    expect(saved.receipts).toEqual([won.receipt]);
    expect(saved.events.filter((e) => e.kind === "approved")).toHaveLength(1);
    expect(stockAt(saved, "WH-D")).toMatchObject({
      available: 0,
      reserved: 150,
    });
    expect(
      saved.snapshot.shipments.filter((x) => x.originId === "WH-D"),
    ).toHaveLength(1);
    expect(totalUnits(saved)).toBe(810);
  });

  it("lets exactly one of an approval and a competing order take the final 100 units", async () => {
    const t = setup();
    const { token, path, run } = await t.atRisk();
    const taken = await t.competingOrder(path, token, 50, run.stateVersion);
    const v = RunViewSchema.parse(taken.json).stateVersion;
    const proposal = await t.plans(path, token, v);
    const [approval, order] = await Promise.all([
      t.approve(path, token, proposal, {
        idempotencyKey: key(1),
        optionId: SUBSTITUTE,
        expectedVersion: v,
      }),
      t.competingOrder(path, token, 100, v, eventKey(100)),
    ]);
    expect([approval.status, order.status].sort()).toEqual([200, 409]);
    const saved = await t.view(path, token);
    expect(saved.stateVersion).toBe(v + 1);
    expect(stockAt(saved, "WH-D")).toMatchObject({
      available: 0,
      reserved: 150,
    });
    expect(totalUnits(saved)).toBe(810);
    if (approval.status === 409) {
      // The order won: the substitution is refused and fresh plans say why.
      const lost = refusalOf(approval.json);
      expect(saved.receipts).toEqual([]);
      const fresh = lost.fresh!.orders[0]!.comparison;
      const sub = fresh.options.find((o) => o.id === SUBSTITUTE)!;
      expect(sub.feasible).toBe(false);
      expect(sub.rejections.map((r) => r.code)).toContain("stock-short");
      expect(fresh.options.some((o) => o.feasible)).toBe(true);
    } else {
      expect(saved.receipts).toHaveLength(1);
      expect(
        saved.events.filter((e) => e.kind === "competing-order"),
      ).toHaveLength(1);
    }
  });

  it("refuses a stale approval after a competing order takes Kanpur's stock, and offers a newly feasible plan", async () => {
    const t = setup();
    const { token, path, run } = await t.atRisk();
    const proposal = await t.plans(path, token, run.stateVersion);
    const taken = await t.competingOrder(path, token, 100, run.stateVersion);
    expect(taken.status).toBe(200);
    const now = RunViewSchema.parse(taken.json);
    expect(stockAt(now, "WH-D")).toMatchObject({
      available: 50,
      reserved: 100,
    });
    expect(now.events.at(-1)).toMatchObject({
      kind: "competing-order",
      locationId: "WH-D",
      units: 100,
    });

    const res = await t.approve(path, token, proposal, {
      idempotencyKey: key(1),
      optionId: SUBSTITUTE,
      expectedVersion: now.stateVersion,
    });
    expect(res.status).toBe(409);
    const refusal = refusalOf(res.json);
    expect(refusal.error.code).toBe("plan-rejected");
    expect(refusal.reasons.map((r) => r.message)).toEqual([
      "Kanpur DC has 50 cartons available (100 reserved for other orders); the plan needs 100.",
    ]);
    // Nothing was written.
    const saved = await t.view(path, token);
    expect(saved.stateVersion).toBe(now.stateVersion);
    expect(saved.snapshot).toEqual(now.snapshot);
    expect(saved.receipts).toEqual([]);
    // Fresh plans from the run as it is now: Kanpur is ruled out, another plan is possible.
    const fresh = refusal.fresh!;
    expect(fresh.stateVersion).toBe(now.stateVersion);
    expect(fresh.requestId).toBe(res.requestId);
    const c = fresh.orders[0]!.comparison;
    expect(c.options.find((o) => o.id === SUBSTITUTE)?.feasible).toBe(false);
    const best = c.options.find((o) => o.id === c.recommendedId)!;
    expect(best.feasible).toBe(true);
    expect(best.id).not.toBe(SUBSTITUTE);

    const retry = await t.approve(path, token, fresh, {
      idempotencyKey: key(2),
      optionId: best.id,
      expectedVersion: now.stateVersion,
    });
    expect(retry.status).toBe(200);
    expect(resultOf(retry.json).receipt.optionId).toBe(best.id);
  });

  it("refuses an expired proposal and changes nothing", async () => {
    const t = setup();
    const { token, path, run } = await t.atRisk();
    const proposal = await t.plans(path, token, run.stateVersion);
    t.advance(15 * 60_000);
    const res = await t.approve(path, token, proposal, {
      idempotencyKey: key(1),
      optionId: SUBSTITUTE,
      expectedVersion: run.stateVersion,
    });
    expect(res.status).toBe(410);
    const refusal = refusalOf(res.json);
    expect(refusal.error.code).toBe("plan-expired");
    expect(refusal.fresh?.planId).not.toBe(proposal.planId);
    const saved = await t.view(path, token);
    expect(saved.stateVersion).toBe(run.stateVersion);
    expect(saved.snapshot).toEqual(run.snapshot);
    expect(saved.receipts).toEqual([]);
  });

  it("approves a plan set once only", async () => {
    const t = setup();
    const { token, path, run } = await t.atRisk();
    const proposal = await t.plans(path, token, run.stateVersion);
    const first = await t.approve(path, token, proposal, {
      idempotencyKey: key(1),
      optionId: SUBSTITUTE,
      expectedVersion: run.stateVersion,
    });
    expect(first.status).toBe(200);
    const second = await t.approve(path, token, proposal, {
      idempotencyKey: key(2),
      optionId: "wait:SHP-1",
      expectedVersion: run.stateVersion + 1,
    });
    expect(second.status).toBe(409);
    expect(refusalOf(second.json).error.message).toMatch(/already approved/);
    expect((await t.view(path, token)).receipts).toHaveLength(1);
  });

  it("answers a plan set approved while the request was in flight with the run as saved", async () => {
    const t = setup();
    const { token, path, run } = await t.atRisk();
    const proposal = await t.plans(path, token, run.stateVersion);
    // The other dispatcher's approval lands after this request has read the
    // run but before it reads the plan set.
    const read = t.repo.getStoredPlan.bind(t.repo);
    let raced = false;
    t.repo.getStoredPlan = async (runId, planId) => {
      if (!raced) {
        raced = true;
        const first = await t.approve(path, token, proposal, {
          idempotencyKey: key(1),
          optionId: SUBSTITUTE,
          expectedVersion: run.stateVersion,
        });
        expect(first.status).toBe(200);
      }
      return read(runId, planId);
    };
    const late = await t.approve(path, token, proposal, {
      idempotencyKey: key(2),
      optionId: SUBSTITUTE,
      expectedVersion: run.stateVersion,
    });
    expect(late.status).toBe(409);
    const lost = refusalOf(late.json);
    expect(lost.error.message).toMatch(/already approved/);
    expect(lost.run?.stateVersion).toBe(run.stateVersion + 1);
    expect(lost.run?.receipts).toHaveLength(1);
  });

  it("refuses an approval made from a version the run has moved past", async () => {
    const t = setup();
    const { token, path, run } = await t.atRisk();
    const proposal = await t.plans(path, token, run.stateVersion);
    const res = await t.approve(path, token, proposal, {
      idempotencyKey: key(1),
      optionId: SUBSTITUTE,
      expectedVersion: run.stateVersion - 1,
    });
    expect(res.status).toBe(409);
    expect(refusalOf(res.json).error.code).toBe("conflict");
    expect((await t.view(path, token)).stateVersion).toBe(run.stateVersion);
  });

  it("checks the plan again at the current minute: new times while it still holds, refused once the truck has moved on", async () => {
    const t = setup();
    const { token, path, run } = await t.atRisk();
    const proposal = await t.plans(path, token, run.stateVersion);
    const proposed = proposal.orders[0]!.comparison.options.find(
      (o) => o.id === SUBSTITUTE,
    )!;
    const played = RunViewSchema.parse(
      (
        await t.call("POST", `${path}/clock`, {
          token,
          body: { action: "play", expectedVersion: run.stateVersion },
        })
      ).json,
    );
    // Ten simulated minutes on, Truck 1 has not yet reached the junction the plan starts from.
    t.advance(1_000);
    const later = await t.approve(path, token, proposal, {
      idempotencyKey: key(1),
      optionId: SUBSTITUTE,
      expectedVersion: played.stateVersion,
    });
    expect(later.status).toBe(200);
    const receipt = resultOf(later.json).receipt;
    expect(receipt.minute).toBe(70);
    expect(receipt.proposalMinute).toBe(60);
    // Kanpur starts loading at the approval minute, so the hospital gets the units later than proposed.
    expect(receipt.arrivals[0]!.eta).toBeGreaterThan(proposed.arrivals[0]!.eta);

    // A second run: forty minutes on, the truck is past that junction.
    const u = setup();
    const second = await u.atRisk();
    const p2 = await u.plans(
      second.path,
      second.token,
      second.run.stateVersion,
    );
    const played2 = RunViewSchema.parse(
      (
        await u.call("POST", `${second.path}/clock`, {
          token: second.token,
          body: { action: "play", expectedVersion: second.run.stateVersion },
        })
      ).json,
    );
    u.advance(4_000);
    const moved = await u.approve(second.path, second.token, p2, {
      idempotencyKey: key(1),
      optionId: SUBSTITUTE,
      expectedVersion: played2.stateVersion,
    });
    expect(moved.status).toBe(409);
    const refusal = refusalOf(moved.json);
    expect(refusal.error.code).toBe("plan-rejected");
    expect(refusal.reasons[0]!.message).toMatch(/trucks have moved on/);
    expect(refusal.fresh?.minute).toBe(100);
  });

  it("keeps receipts in every later view of the run, through clock commands and a reset", async () => {
    const t = setup();
    const { token, path, run } = await t.atRisk();
    const proposal = await t.plans(path, token, run.stateVersion);
    const { receipt } = resultOf(
      (
        await t.approve(path, token, proposal, {
          idempotencyKey: key(1),
          optionId: SUBSTITUTE,
          expectedVersion: run.stateVersion,
        })
      ).json,
    );
    let version = run.stateVersion + 1;
    for (const action of ["play", "pause", "reset"]) {
      const res = await t.call("POST", `${path}/clock`, {
        token,
        body: { action, expectedVersion: version },
      });
      expect(res.status).toBe(200);
      const v = RunViewSchema.parse(res.json);
      expect(v.receipts).toEqual([receipt]);
      version = v.stateVersion;
      t.advance(1_000);
    }
    expect((await t.view(path, token)).receipts).toEqual([receipt]);
  });

  it("refuses what-if plans, unknown plan sets and malformed requests", async () => {
    const t = setup();
    const { token, path, run } = await t.atRisk();
    const whatIf = PlanProposalSchema.parse(
      (
        await t.call("POST", `${path}/plans`, {
          token,
          body: {
            expectedVersion: run.stateVersion,
            penalties: [{ orderId: "ORD-1", paisePerHour: 0 }],
          },
        })
      ).json,
    );
    const body = {
      idempotencyKey: key(1),
      optionId: SUBSTITUTE,
      expectedVersion: run.stateVersion,
    };
    const w = await t.approve(path, token, whatIf, body);
    expect(w.status).toBe(400);
    expect(ApiErrorSchema.parse(w.json).error.message).toMatch(/what-if/);
    const unknown = await t.call(
      "POST",
      `${path}/plans/44444444-4444-4444-8444-444444444444/approve`,
      { token, body },
    );
    expect(unknown.status).toBe(404);
    const proposal = await t.plans(path, token, run.stateVersion);
    const bad = await t.approve(path, token, proposal, {
      ...body,
      idempotencyKey: "not-a-uuid",
    });
    expect(bad.status).toBe(400);
    const noToken = await t.call(
      "POST",
      `${path}/plans/${proposal.planId}/approve`,
      { body },
    );
    expect(noToken.status).toBe(401);
    const missing = await t.approve(path, token, proposal, {
      ...body,
      optionId: "detour:SHP-1:NOWHERE",
    });
    expect(missing.status).toBe(400);
    expect((await t.view(path, token)).stateVersion).toBe(run.stateVersion);
  });
});

describe("POST /runs/{id}/events, competing order", () => {
  it("sets units aside once, refuses more than the shelf holds, and is labelled simulated in the log", async () => {
    const t = setup();
    const { token, path, run } = await t.atRisk();
    const first = await t.competingOrder(path, token, 100, run.stateVersion);
    expect(first.status).toBe(200);
    const after = RunViewSchema.parse(first.json);
    // A retry with the same event ID changes nothing.
    const retry = await t.competingOrder(path, token, 100, run.stateVersion);
    expect(retry.status).toBe(200);
    expect(RunViewSchema.parse(retry.json).stateVersion).toBe(
      after.stateVersion,
    );
    const reused = await t.competingOrder(
      path,
      token,
      20,
      after.stateVersion,
      eventKey(100),
    );
    expect(reused.status).toBe(409);
    const tooMany = await t.competingOrder(path, token, 51, after.stateVersion);
    expect(tooMany.status).toBe(400);
    expect(ApiErrorSchema.parse(tooMany.json).error.message).toBe(
      "Kanpur DC has only 50 units on the shelf",
    );
    expect(totalUnits(await t.view(path, token))).toBe(810);
  });
});
