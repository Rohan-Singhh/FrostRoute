import {
  ApiErrorSchema,
  type ApiError,
} from "../../../packages/contracts/src/index";
import { getHealth } from "./routes/health";
import { approvePlan } from "./routes/approve";
import { createPlans } from "./routes/plans";
import {
  DEFAULT_RUNS_PER_DAY,
  clockCommand,
  fogEvent,
  createRun,
  getRun,
  type RunDeps,
} from "./routes/runs";
import type { RunRepo } from "./storage/runRepo";

/** Transport-neutral request, built by the Lambda handler or the Vite dev adapter. */
export interface ApiRequest {
  method: string;
  path: string;
  requestId: string;
  /** Lower-case header names. */
  headers: Record<string, string | undefined>;
  body?: string;
}

export interface ApiResponse {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
}

export interface RouteResult {
  statusCode: number;
  body: unknown;
  headers?: Record<string, string>;
}

export interface Logger {
  info(entry: Record<string, unknown>): void;
  error(entry: Record<string, unknown>): void;
}

type ErrorCode = ApiError["error"]["code"];
type Handler = (
  req: ApiRequest,
  params: string[],
  error: (status: number, code: ErrorCode, message: string) => RouteResult,
) => Promise<RouteResult>;

/** True for paths the API owns. The Vite dev adapter forwards only these. */
export function isApiPath(path: string): boolean {
  return path === "/health" || path === "/runs" || path.startsWith("/runs/");
}

export function createApi(deps: {
  repo: RunRepo;
  logger?: Logger;
  now?: () => Date;
  runsPerDay?: number;
  newRunId?: () => string;
  newToken?: () => string;
  newPlanId?: () => string;
  /** The code version reported by /health. */
  build?: string;
}) {
  const logger = deps.logger ?? console;
  const build = deps.build ?? "local";
  const runDeps: RunDeps & { newPlanId?: () => string } = {
    repo: deps.repo,
    logger,
    now: deps.now ?? (() => new Date()),
    runsPerDay: deps.runsPerDay ?? DEFAULT_RUNS_PER_DAY,
    newRunId: deps.newRunId,
    newToken: deps.newToken,
    newPlanId: deps.newPlanId,
  };

  const routes: { pattern: RegExp; methods: Record<string, Handler> }[] = [
    {
      pattern: /^\/health$/,
      methods: {
        GET: (req) => getHealth(deps.repo, req.requestId, logger, build),
      },
    },
    {
      pattern: /^\/runs$/,
      methods: { POST: (req, _p, error) => createRun(runDeps, req, error) },
    },
    {
      pattern: /^\/runs\/([^/]+)\/clock$/,
      methods: {
        POST: (req, [runId], error) =>
          clockCommand(runDeps, req, runId ?? "", error),
      },
    },
    {
      pattern: /^\/runs\/([^/]+)\/events$/,
      methods: {
        POST: (req, [runId], error) =>
          fogEvent(runDeps, req, runId ?? "", error),
      },
    },
    {
      pattern: /^\/runs\/([^/]+)\/plans$/,
      methods: {
        POST: (req, [runId], error) =>
          createPlans(runDeps, req, runId ?? "", error),
      },
    },
    {
      pattern: /^\/runs\/([^/]+)\/plans\/([^/]+)\/approve$/,
      methods: {
        POST: (req, [runId, planId], error) =>
          approvePlan(runDeps, req, runId ?? "", planId ?? "", error),
      },
    },
    {
      pattern: /^\/runs\/([^/]+)$/,
      methods: {
        GET: (req, [runId], error) => getRun(runDeps, req, runId ?? "", error),
      },
    },
  ];

  const errorResult = (
    requestId: string,
    statusCode: number,
    code: ErrorCode,
    message: string,
    headers?: Record<string, string>,
  ): RouteResult => ({
    statusCode,
    headers,
    body: ApiErrorSchema.parse({ error: { code, message }, requestId }),
  });

  async function route(request: ApiRequest): Promise<RouteResult> {
    const error = (status: number, code: ErrorCode, message: string) =>
      errorResult(request.requestId, status, code, message);
    for (const { pattern, methods } of routes) {
      const match = pattern.exec(request.path);
      if (!match) continue;
      // CORS preflight. The catch-all route sends OPTIONS here; API Gateway
      // adds the CORS headers, and only for allowed origins.
      if (request.method === "OPTIONS") {
        return {
          statusCode: 204,
          body: null,
          headers: { allow: [...Object.keys(methods), "OPTIONS"].join(", ") },
        };
      }
      const handler = methods[request.method];
      if (!handler) {
        const allow = Object.keys(methods).join(", ");
        return errorResult(
          request.requestId,
          405,
          "method-not-allowed",
          `Use ${allow}`,
          { allow },
        );
      }
      return handler(request, match.slice(1), error);
    }
    return error(404, "not-found", "No such route");
  }

  return {
    async handle(request: ApiRequest): Promise<ApiResponse> {
      const started = Date.now();
      let result: RouteResult;
      try {
        result = await route(request);
      } catch (err) {
        logger.error({
          msg: "unhandled route error",
          requestId: request.requestId,
          error: err instanceof Error ? err.message : String(err),
        });
        result = errorResult(
          request.requestId,
          500,
          "internal",
          "Unexpected error",
        );
      }
      logger.info({
        msg: "request",
        requestId: request.requestId,
        method: request.method,
        path: request.path,
        status: result.statusCode,
        durationMs: Date.now() - started,
      });
      if (result.statusCode === 204) {
        return {
          statusCode: 204,
          headers: { "x-request-id": request.requestId, ...result.headers },
          body: "",
        };
      }
      return {
        statusCode: result.statusCode,
        headers: {
          "content-type": "application/json",
          "cache-control": "no-store",
          "x-request-id": request.requestId,
          ...result.headers,
        },
        body: JSON.stringify(result.body),
      };
    },
  };
}

export type Api = ReturnType<typeof createApi>;
