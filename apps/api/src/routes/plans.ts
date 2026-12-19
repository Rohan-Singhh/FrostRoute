import { randomUUID } from "node:crypto";
import {
  HORIZON_MINUTE,
  PLAN_TTL_SECONDS,
  PlanProposalSchema,
  PlanRequestSchema,
  type PenaltyOverride,
  type PlanProposal,
} from "../../../../packages/contracts/src/index";
import {
  advanceTo,
  knownAt,
  planSet,
  simMinuteAt,
} from "../../../../packages/engine/src/index";
import type { ApiRequest, RouteResult } from "../app";
import { recoveryContextFor } from "../fixtures";
import { ConflictError } from "../storage/runRepo";
import type { StoredRun } from "../storage/runItems";
import { isJson, openRun, parseJson, type ErrorFn, type RunDeps } from "./runs";

export interface PlanDeps extends RunDeps {
  newPlanId?: () => string;
}

/**
 * The minute plans are worked out at: the whole minute the clock shows, as
 * the page shows it, and never before the state's settled minute.
 */
export function planMinute(
  clock: Parameters<typeof simMinuteAt>[0],
  settledMinute: number,
  nowMs: number,
): number {
  return Math.max(Math.floor(simMinuteAt(clock, nowMs)), settledMinute);
}

/**
 * POST /runs/{id}/plans — ranks every recovery plan for every order at risk.
 * The run is settled to the current minute on a copy, never saved, so
 * working plans out changes nothing and never bumps the state version. The
 * proposal is stored as a PLAN# item in the run's plans partition, with its
 * expiry and the state version it came from, so a later approval can name
 * it; storing it is conditioned on the run still being at that version.
 */
export async function createPlans(
  deps: PlanDeps,
  req: ApiRequest,
  runId: string,
  error: ErrorFn,
): Promise<RouteResult> {
  const parsed = parseJson(req, error);
  if (!isJson(parsed)) return parsed as RouteResult;
  const request = PlanRequestSchema.safeParse(parsed.json);
  if (!request.success) {
    return error(
      400,
      "bad-request",
      'Send {"expectedVersion": n} or {"expectedVersion": n, "penalties": [{"orderId": "ORD-1", "paisePerHour": 0-10000000}]}, one penalty per order',
    );
  }
  const opened = await openRun(deps, req, runId, error);
  if ("failed" in opened) return opened.failed;
  const run = opened.run;
  if (request.data.expectedVersion !== run.meta.stateVersion) {
    return error(
      409,
      "conflict",
      `The run is at version ${run.meta.stateVersion}; reload it and try again`,
    );
  }
  const penalties = request.data.penalties ?? [];
  const unknown = penalties.find(
    (p) => !run.snapshot.orders.some((o) => o.id === p.orderId),
  );
  if (unknown) {
    return error(400, "bad-request", `No order ${unknown.orderId} in this run`);
  }

  const made = await proposePlans(deps, run, req.requestId, penalties);
  if (made.kind === "day-over") {
    return error(
      400,
      "bad-request",
      "The simulated day is over. Reset the run first.",
    );
  }
  if (made.kind === "no-rates") {
    return error(400, "bad-request", "This run's network has no rate card");
  }
  if (made.kind === "conflict") {
    return error(
      409,
      "conflict",
      "The run changed meanwhile; reload it and try again",
    );
  }
  const { proposal } = made;
  const minute = proposal.minute;
  deps.logger.info({
    msg: "plans",
    requestId: req.requestId,
    runId,
    planId: proposal.planId,
    stateVersion: proposal.stateVersion,
    minute,
    evaluated: proposal.evaluated,
    orders: proposal.orders.map((o) => ({
      orderId: o.comparison.orderId,
      recommended: o.comparison.recommendedId,
      partial: o.comparison.partial,
    })),
    whatIf: penalties.length > 0,
  });
  return { statusCode: 201, body: proposal };
}

/**
 * Works every plan out from the run settled to the current minute on a copy
 * (never saved), with only what is known then (knownAt), and stores the proposal, conditioned on the run still being
 * at its version. Used by POST /plans and, after a refused approval, to give
 * the dispatcher fresh plans.
 */
export async function proposePlans(
  deps: PlanDeps,
  run: StoredRun,
  requestId: string,
  penalties: PenaltyOverride[] = [],
): Promise<
  | { kind: "proposal"; proposal: PlanProposal }
  | { kind: "day-over" }
  | { kind: "no-rates" }
  | { kind: "conflict" }
> {
  const ctx = recoveryContextFor(run.meta.fixtureId);
  if (!ctx) return { kind: "no-rates" };
  const now = deps.now();
  const minute = planMinute(
    run.meta.clock,
    run.meta.settledMinute,
    now.getTime(),
  );
  if (minute >= HORIZON_MINUTE) return { kind: "day-over" };
  // One frozen copy: every strategy is evaluated against the same state, as
  // the dispatcher knows it then (a breakdown still ahead is not in it).
  const frozen = knownAt(advanceTo(run.snapshot, minute).snapshot, minute);
  const set = planSet(frozen, minute, ctx, penalties);
  const expiresMs = Math.min(
    now.getTime() + PLAN_TTL_SECONDS * 1000,
    run.meta.expiresAt * 1000,
  );
  const proposal: PlanProposal = PlanProposalSchema.parse({
    planId: (deps.newPlanId ?? randomUUID)(),
    runId: run.meta.runId,
    requestId,
    stateVersion: run.meta.stateVersion,
    minute,
    createdAt: now.toISOString(),
    expiresAt: new Date(expiresMs).toISOString(),
    rateCardId: ctx.rates.id,
    penalties,
    evaluated: set.evaluated,
    orders: set.orders,
  });
  try {
    await deps.repo.savePlan(proposal, run.meta.expiresAt);
  } catch (err) {
    if (err instanceof ConflictError) return { kind: "conflict" };
    throw err;
  }
  return { kind: "proposal", proposal };
}
