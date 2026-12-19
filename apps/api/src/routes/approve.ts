import { createHash } from "node:crypto";
import {
  ApprovalRefusalSchema,
  ApprovalResultSchema,
  ApproveRequestSchema,
  HORIZON_MINUTE,
  type ApprovalReceipt,
  type ApproveRequest,
  type RecoveryOption,
  type Rejection,
} from "../../../../packages/contracts/src/index";
import {
  applyPlan,
  knownAt,
  recheckPlan,
  stockDiff,
} from "../../../../packages/engine/src/index";
import type { ApiRequest, RouteResult } from "../app";
import { recoveryContextFor } from "../fixtures";
import { ConflictError, ReceiptExistsError } from "../storage/runRepo";
import type { StoredRun } from "../storage/runItems";
import { planMinute, proposePlans, type PlanDeps } from "./plans";
import {
  isJson,
  openRun,
  parseJson,
  settle,
  toRunView,
  type ErrorFn,
  type Recorder,
} from "./runs";

/**
 * POST /runs/{id}/plans/{planId}/approve — carries out one plan of a stored
 * proposal, once.
 *
 * 1. An identical retry (same idempotency key, same request) returns the
 *    original receipt; the same key with a different request is refused.
 * 2. The proposal must exist, not have expired, never have been approved,
 *    and not use what-if penalties. The dispatcher must be looking at the
 *    run's current version.
 * 3. The run is settled to the current minute and the plan is worked out
 *    again from there (recheckPlan): it must still be possible and make the
 *    same physical changes. Its times and costs are the fresh ones.
 * 4. The plan's changes, the new version, the proposal's approval mark, the
 *    receipt and the audit event are saved in one conditioned transaction
 *    (repo.commitPlan). Stock is only set aside (reserved) now; it moves
 *    when a truck departs or arrives.
 *
 * Any refusal writes nothing to the run and returns the reasons, the run as
 * saved and a fresh proposal worked out from it.
 */

/** Identifies an approval by its content, so a retry is told apart from a reused key. */
export function approvalDigest(planId: string, r: ApproveRequest): string {
  const canonical = JSON.stringify([
    r.idempotencyKey,
    planId,
    r.optionId,
    [...(r.acceptedApprovals ?? [])].sort(),
  ]);
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export async function approvePlan(
  deps: PlanDeps,
  req: ApiRequest,
  runId: string,
  planId: string,
  error: ErrorFn,
): Promise<RouteResult> {
  const parsed = parseJson(req, error);
  if (!isJson(parsed)) return parsed as RouteResult;
  const request = ApproveRequestSchema.safeParse(parsed.json);
  if (!request.success) {
    return error(
      400,
      "bad-request",
      'Send {"idempotencyKey": uuid, "optionId": "...", "expectedVersion": n} and, to accept another order\'s lateness, "acceptedApprovals": ["ORD-2"]',
    );
  }
  const opened = await openRun(deps, req, runId, error);
  if ("failed" in opened) return opened.failed;
  const run = opened.run;
  const r = request.data;
  const digest = approvalDigest(planId, r);
  const now = deps.now();

  const replay = (saved: StoredRun, receipt: ApprovalReceipt): RouteResult => {
    if (receipt.requestDigest !== digest) {
      return error(
        409,
        "key-reused",
        "This idempotency key was already used for a different approval",
      );
    }
    deps.logger.info({
      msg: "approval replayed",
      requestId: req.requestId,
      runId,
      receiptId: receipt.receiptId,
      originalRequestId: receipt.requestId,
    });
    return {
      statusCode: 200,
      body: ApprovalResultSchema.parse({
        receipt,
        replayed: true,
        run: toRunView(saved, now),
      }),
    };
  };

  /** Refuses with reasons, the run as saved and fresh plans from it. Writes nothing to the run. */
  const refuse = async (
    status: 409 | 410,
    code: "conflict" | "plan-expired" | "plan-rejected" | "needs-approval",
    message: string,
    reasons: Rejection[],
    saved: StoredRun | null,
    fresh = true,
  ): Promise<RouteResult> => {
    let proposal = null;
    if (fresh && saved) {
      const made = await proposePlans(deps, saved, req.requestId);
      if (made.kind === "proposal") proposal = made.proposal;
    }
    deps.logger.info({
      msg: "approval refused",
      requestId: req.requestId,
      runId,
      planId,
      optionId: r.optionId,
      code,
      reasons: reasons.map((x) => x.code),
      freshPlanId: proposal?.planId ?? null,
    });
    return {
      statusCode: status,
      body: ApprovalRefusalSchema.parse({
        error: { code, message },
        requestId: req.requestId,
        reasons,
        fresh: proposal,
        run: saved ? toRunView(saved, now) : null,
      }),
    };
  };

  // 1. An identical retry gets the original result, whatever happened since.
  const earlier = run.receipts?.find((x) => x.receiptId === r.idempotencyKey);
  if (earlier) return replay(run, earlier);

  // 2. The proposal, as stored on the server: never trust the client's copy.
  const stored = UUID.test(planId)
    ? await deps.repo.getStoredPlan(runId, planId)
    : null;
  if (!stored) return error(404, "not-found", "No such plan set in this run");
  const { proposal } = stored;
  if (proposal.penalties.length) {
    return error(
      400,
      "bad-request",
      "These plans were ranked with a what-if late penalty. Compare them again with the contract penalties before approving one.",
    );
  }
  const option = proposal.orders
    .flatMap((o) => o.comparison.options)
    .find((o) => o.id === r.optionId);
  if (!option) {
    return error(400, "bad-request", "That plan is not in this plan set");
  }
  if (now.getTime() >= Date.parse(proposal.expiresAt)) {
    return refuse(
      410,
      "plan-expired",
      "These plans have expired, so none of them can be approved. Fresh plans are worked out from the run as it is now.",
      [],
      run,
    );
  }
  if (stored.approval) {
    // The approval may have been saved after this request read the run:
    // answer with the run as saved now, so the browser does not act on a
    // version that is already gone.
    const latest = (await deps.repo.getRun(runId)) ?? run;
    const won = latest.receipts?.find((x) => x.receiptId === r.idempotencyKey);
    if (won) return replay(latest, won);
    return refuse(
      409,
      "conflict",
      "A plan from this plan set was already approved. Fresh plans are worked out from the run as it is now.",
      [],
      latest,
    );
  }
  if (r.expectedVersion !== run.meta.stateVersion) {
    return refuse(
      409,
      "conflict",
      `The run is at version ${run.meta.stateVersion}, not ${r.expectedVersion}: it changed since you looked. Nothing was approved.`,
      [],
      run,
    );
  }
  if (!option.feasible) {
    return refuse(
      409,
      "plan-rejected",
      "This plan was not possible when it was worked out.",
      option.rejections,
      run,
    );
  }

  // 3. Check the plan again at the current minute.
  const ctx = recoveryContextFor(run.meta.fixtureId);
  if (!ctx) {
    return error(400, "bad-request", "This run's network has no rate card");
  }
  const minute = planMinute(
    run.meta.clock,
    run.meta.settledMinute,
    now.getTime(),
  );
  if (minute >= HORIZON_MINUTE) {
    return error(
      400,
      "bad-request",
      "The simulated day is over. Reset the run first.",
    );
  }
  const at = now.toISOString();
  let seq = run.meta.eventSeq;
  const record: Recorder = (e) => ({ seq: ++seq, at, ...e });
  const settled = settle(run, minute, record);
  // Checked and applied with what is known now, as the plans were worked
  // out: a breakdown still ahead stays in the run, unseen until it happens.
  const known = knownAt(settled.snapshot, minute);
  const checked = recheckPlan(known, minute, ctx, option);
  if (!checked.ok) {
    return refuse(
      409,
      "plan-rejected",
      "This plan no longer holds against the run as it is now, so it was not approved. Nothing was changed.",
      checked.rejections,
      run,
    );
  }
  const accepted = new Set(r.acceptedApprovals ?? []);
  const missing = checked.option.approvals.filter(
    (a) => !accepted.has(a.orderId),
  );
  if (missing.length) {
    return refuse(
      409,
      "needs-approval",
      "This plan makes another order late. Accept that explicitly to approve it.",
      missing.map((a) => ({ code: "deadline" as const, message: a.message })),
      run,
      false,
    );
  }
  const applied = withAllDisruptions(
    applyPlan(known, checked.option, ctx.ops),
    settled.snapshot,
  );
  if (!applied.ok) {
    return refuse(
      409,
      "plan-rejected",
      "This plan cannot be applied to the run as it is now. Nothing was changed.",
      applied.rejections,
      run,
    );
  }

  // 4. One transaction: changes, version, approval mark, receipt, audit event.
  const receipt = buildReceipt({
    run,
    proposal: {
      planId,
      requestId: proposal.requestId,
      minute: proposal.minute,
      stateVersion: proposal.stateVersion,
    },
    proposed: option,
    option: checked.option,
    request: r,
    digest,
    requestId: req.requestId,
    at,
    minute,
    shipmentIds: applied.shipmentIds,
    stock: stockDiff(settled.snapshot, applied.snapshot),
  });
  settled.events.push(
    record({
      kind: "approved",
      minute,
      planId,
      optionId: option.id,
      receiptId: receipt.receiptId,
      requestId: req.requestId,
    }),
  );
  const next: StoredRun = {
    meta: {
      ...run.meta,
      stateVersion: run.meta.stateVersion + 1,
      settledMinute: minute,
      eventSeq: seq,
    },
    snapshot: applied.snapshot,
    events: [...run.events, ...settled.events],
    ...(run.receipts ? { receipts: run.receipts } : {}),
  };
  try {
    await deps.repo.commitPlan({
      previous: run,
      next,
      planId,
      mark: {
        receiptId: receipt.receiptId,
        optionId: option.id,
        approvedAt: at,
      },
      receipt,
    });
  } catch (err) {
    if (!(err instanceof ConflictError || err instanceof ReceiptExistsError)) {
      throw err;
    }
    // Lost a race. Nothing of this request was written; see who won.
    const latest = await deps.repo.getRun(runId);
    const won = latest?.receipts?.find((x) => x.receiptId === r.idempotencyKey);
    if (latest && won) return replay(latest, won);
    return refuse(
      409,
      "conflict",
      "Another change to this run was saved first, so this approval was not saved. Nothing of it was written.",
      latest ? reasonsNow(latest, option, deps.now()) : [],
      latest,
    );
  }
  deps.logger.info({
    msg: "plan approved",
    requestId: req.requestId,
    runId,
    planId,
    optionId: option.id,
    receiptId: receipt.receiptId,
    minute,
    stateVersion: next.meta.stateVersion,
    reservations: receipt.reservations,
    shipments: receipt.shipmentIds,
  });
  return {
    statusCode: 200,
    body: ApprovalResultSchema.parse({
      receipt,
      replayed: false,
      run: toRunView(
        { ...next, receipts: [...(next.receipts ?? []), receipt] },
        now,
      ),
    }),
  };
}

/** Why a plan would not hold on the run as saved now (empty when it still would). */
function reasonsNow(
  run: StoredRun,
  option: RecoveryOption,
  now: Date,
): Rejection[] {
  const ctx = recoveryContextFor(run.meta.fixtureId);
  if (!ctx) return [];
  const minute = planMinute(
    run.meta.clock,
    run.meta.settledMinute,
    now.getTime(),
  );
  if (minute >= HORIZON_MINUTE) return [];
  const { snapshot } = settle(run, minute, (e) => ({
    seq: 1,
    at: now.toISOString(),
    ...e,
  }));
  const checked = recheckPlan(knownAt(snapshot, minute), minute, ctx, option);
  return checked.ok ? [] : checked.rejections;
}

/**
 * A plan applied to the known run, with the run's every disruption put
 * back: a plan never changes disruptions, and the ones not yet known must
 * still happen.
 */
function withAllDisruptions(
  applied: ReturnType<typeof applyPlan>,
  run: StoredRun["snapshot"],
): ReturnType<typeof applyPlan> {
  return applied.ok
    ? {
        ...applied,
        snapshot: { ...applied.snapshot, disruptions: run.disruptions },
      }
    : applied;
}

/** The receipt: what was approved, when, by which request, and every stock row it changed. */
function buildReceipt(p: {
  run: StoredRun;
  proposal: {
    planId: string;
    requestId: string;
    minute: number;
    stateVersion: number;
  };
  proposed: RecoveryOption;
  option: RecoveryOption;
  request: ApproveRequest;
  digest: string;
  requestId: string;
  at: string;
  minute: number;
  shipmentIds: string[];
  stock: ApprovalReceipt["stock"];
}): ApprovalReceipt {
  const { option } = p;
  return {
    receiptId: p.request.idempotencyKey,
    runId: p.run.meta.runId,
    planId: p.proposal.planId,
    optionId: option.id,
    strategy: option.strategy,
    title: option.title,
    orderIds: option.orderIds,
    requestId: p.requestId,
    proposalRequestId: p.proposal.requestId,
    requestDigest: p.digest,
    approvedAt: p.at,
    minute: p.minute,
    proposalMinute: p.proposal.minute,
    proposalStateVersion: p.proposal.stateVersion,
    stateVersion: {
      before: p.run.meta.stateVersion,
      after: p.run.meta.stateVersion + 1,
    },
    acceptedApprovals: option.approvals
      .map((a) => a.orderId)
      .filter((id) => (p.request.acceptedApprovals ?? []).includes(id)),
    arrivals: option.arrivals,
    totalPaise: option.totalPaise,
    partial: option.partial,
    proposedTotalPaise: p.proposed.totalPaise,
    shipmentIds: p.shipmentIds,
    reservations: option.changes.stockMoves.filter(
      (m) => m.from !== "in-transit",
    ),
    onArrival: option.changes.stockMoves.filter((m) => m.from === "in-transit"),
    stock: p.stock,
  };
}
