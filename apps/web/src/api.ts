import {
  ApiErrorSchema,
  ApprovalRefusalSchema,
  ApprovalResultSchema,
  type ApprovalRefusal,
  type ApprovalResult,
  type ApproveRequest,
  type CompetingOrderRequest,
  type ClockCommand,
  CreatedRunSchema,
  type FogEventRequest,
  HealthSchema,
  PlanProposalSchema,
  RUN_TOKEN_HEADER,
  type PlanProposal,
  type PlanRequest,
  RunViewSchema,
  type CreatedRun,
  type Health,
  type RunView,
} from "../../../packages/contracts/src/index";

/** Empty means same origin, which the Vite dev server answers locally. */
export const apiBase = (import.meta.env.VITE_API_URL ?? "").replace(/\/+$/, "");

export type HealthResult =
  { kind: "health"; health: Health } | { kind: "unreachable"; detail: string };

/** GET /health. 200 and 503 both carry a typed body; anything else is unreachable. */
export async function fetchHealth(signal: AbortSignal): Promise<HealthResult> {
  let response: Response;
  try {
    response = await fetch(`${apiBase}/health`, { signal, cache: "no-store" });
  } catch (error) {
    if (signal.aborted) return { kind: "unreachable", detail: "Timed out" };
    return {
      kind: "unreachable",
      detail: error instanceof Error ? error.message : "Network error",
    };
  }
  if (response.status !== 200 && response.status !== 503) {
    return { kind: "unreachable", detail: `HTTP ${response.status}` };
  }
  const body: unknown = await response.json().catch(() => null);
  const parsed = HealthSchema.safeParse(body);
  if (!parsed.success) {
    return { kind: "unreachable", detail: "Unexpected response" };
  }
  return { kind: "health", health: parsed.data };
}

export type RunResult =
  | { kind: "run"; run: RunView }
  /** Unknown, expired, or this token does not open it: start a new run. */
  | { kind: "gone"; detail: string }
  | { kind: "error"; detail: string };

async function readError(response: Response): Promise<string> {
  const body: unknown = await response.json().catch(() => null);
  const parsed = ApiErrorSchema.safeParse(body);
  return parsed.success ? parsed.data.error.message : `HTTP ${response.status}`;
}

/** POST /runs. The token in the result is shown once and must be kept by the caller. */
export async function createRun(
  fixture: string,
): Promise<
  { kind: "created"; created: CreatedRun } | { kind: "error"; detail: string }
> {
  try {
    const response = await fetch(`${apiBase}/runs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ fixture }),
    });
    if (response.status !== 201) {
      return { kind: "error", detail: await readError(response) };
    }
    const parsed = CreatedRunSchema.safeParse(await response.json());
    return parsed.success
      ? { kind: "created", created: parsed.data }
      : { kind: "error", detail: "Unexpected response" };
  } catch (error) {
    return {
      kind: "error",
      detail: error instanceof Error ? error.message : "Network error",
    };
  }
}

/** GET /runs/{id} with the run token. */
export async function getRun(
  runId: string,
  token: string,
  signal: AbortSignal,
): Promise<RunResult> {
  try {
    const response = await fetch(
      `${apiBase}/runs/${encodeURIComponent(runId)}`,
      {
        headers: { [RUN_TOKEN_HEADER]: token },
        cache: "no-store",
        signal,
      },
    );
    if (response.status === 403 || response.status === 404) {
      return { kind: "gone", detail: await readError(response) };
    }
    if (response.status !== 200) {
      return { kind: "error", detail: await readError(response) };
    }
    const parsed = RunViewSchema.safeParse(await response.json());
    return parsed.success
      ? { kind: "run", run: parsed.data }
      : { kind: "error", detail: "Unexpected response" };
  } catch (error) {
    return {
      kind: "error",
      detail: error instanceof Error ? error.message : "Network error",
    };
  }
}

export type CommandResult =
  | RunResult
  /** Another tab or request changed the run first. Reload and retry. */
  | { kind: "conflict"; detail: string };

/** POST /runs/{id}/clock. */
export const sendClock = (
  runId: string,
  token: string,
  command: ClockCommand,
) => postToRun(runId, token, "clock", command);

/** POST /runs/{id}/events. Resending the same eventId is safe: it is applied once. */
export const sendFog = (runId: string, token: string, event: FogEventRequest) =>
  postToRun(runId, token, "events", event);

/** POST /runs/{id}/events for a pile-up, speed limit or breakdown. Resending the same eventId is safe. */
export const sendEvent = (
  runId: string,
  token: string,
  event: { eventId: string; kind: string; expectedVersion: number },
) => postToRun(runId, token, "events", event);

/** POST /runs/{id}/events with a simulated competing order. Resending the same eventId is safe. */
export const sendCompetingOrder = (
  runId: string,
  token: string,
  event: CompetingOrderRequest,
) => postToRun(runId, token, "events", event);

async function postToRun(
  runId: string,
  token: string,
  path: "clock" | "events",
  body: unknown,
): Promise<CommandResult> {
  try {
    const response = await fetch(
      `${apiBase}/runs/${encodeURIComponent(runId)}/${path}`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          [RUN_TOKEN_HEADER]: token,
        },
        body: JSON.stringify(body),
      },
    );
    if (response.status === 409) {
      return { kind: "conflict", detail: await readError(response) };
    }
    if (response.status === 403 || response.status === 404) {
      return { kind: "gone", detail: await readError(response) };
    }
    if (response.status !== 200) {
      return { kind: "error", detail: await readError(response) };
    }
    const parsed = RunViewSchema.safeParse(await response.json());
    return parsed.success
      ? { kind: "run", run: parsed.data }
      : { kind: "error", detail: "Unexpected response" };
  } catch (error) {
    return {
      kind: "error",
      detail: error instanceof Error ? error.message : "Network error",
    };
  }
}

export type PlansResult =
  | { kind: "plans"; proposal: PlanProposal }
  | Exclude<CommandResult, { kind: "run" }>;

/**
 * POST /runs/{id}/plans. Works the plans out on the server from the run as it
 * stands now; the run itself is not changed.
 */
export async function requestPlans(
  runId: string,
  token: string,
  body: PlanRequest,
): Promise<PlansResult> {
  try {
    const response = await fetch(
      `${apiBase}/runs/${encodeURIComponent(runId)}/plans`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          [RUN_TOKEN_HEADER]: token,
        },
        body: JSON.stringify(body),
      },
    );
    if (response.status === 409) {
      return { kind: "conflict", detail: await readError(response) };
    }
    if (response.status === 403 || response.status === 404) {
      return { kind: "gone", detail: await readError(response) };
    }
    if (response.status !== 201) {
      return { kind: "error", detail: await readError(response) };
    }
    const parsed = PlanProposalSchema.safeParse(await response.json());
    return parsed.success
      ? { kind: "plans", proposal: parsed.data }
      : { kind: "error", detail: "Unexpected response" };
  } catch (error) {
    return {
      kind: "error",
      detail: error instanceof Error ? error.message : "Network error",
    };
  }
}

export type ApproveResult =
  | { kind: "approved"; result: ApprovalResult }
  /** Refused (409, or 410 when the plans expired): nothing was saved. */
  | { kind: "refused"; status: number; refusal: ApprovalRefusal }
  | { kind: "gone"; detail: string }
  | { kind: "error"; detail: string }
  /** The request may not have reached the server: resend it with the same key. */
  | { kind: "network"; detail: string };

/**
 * POST /runs/{id}/plans/{planId}/approve. The body's idempotencyKey makes a
 * resend safe: the server returns the first result instead of approving twice.
 */
export async function approvePlan(
  runId: string,
  token: string,
  planId: string,
  body: ApproveRequest,
): Promise<ApproveResult> {
  let response: Response;
  try {
    response = await fetch(
      `${apiBase}/runs/${encodeURIComponent(runId)}/plans/${encodeURIComponent(planId)}/approve`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          [RUN_TOKEN_HEADER]: token,
        },
        body: JSON.stringify(body),
      },
    );
  } catch (error) {
    return {
      kind: "network",
      detail: error instanceof Error ? error.message : "Network error",
    };
  }
  if (response.status === 409 || response.status === 410) {
    const body: unknown = await response.json().catch(() => null);
    const refusal = ApprovalRefusalSchema.safeParse(body);
    if (refusal.success) {
      return {
        kind: "refused",
        status: response.status,
        refusal: refusal.data,
      };
    }
    const plain = ApiErrorSchema.safeParse(body);
    return {
      kind: "error",
      detail: plain.success
        ? plain.data.error.message
        : `HTTP ${response.status}`,
    };
  }
  // A 404 here may mean only that the plan set is unknown, so the run is kept.
  if (response.status === 403) {
    return { kind: "gone", detail: await readError(response) };
  }
  if (response.status !== 200) {
    return { kind: "error", detail: await readError(response) };
  }
  const parsed = ApprovalResultSchema.safeParse(await response.json());
  return parsed.success
    ? { kind: "approved", result: parsed.data }
    : { kind: "error", detail: "Unexpected response" };
}
