import {
  ApiErrorSchema,
  type ApiError,
} from "../../../packages/contracts/src/index";
import { getHealth } from "./routes/health";
import type { RunRepo } from "./storage/runRepo";

/** Transport-neutral request, built by the Lambda handler or the Vite dev adapter. */
export interface ApiRequest {
  method: string;
  path: string;
  requestId: string;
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

type Route = (request: ApiRequest) => Promise<RouteResult>;

/** Paths the API owns. The Vite dev adapter forwards only these. */
export const API_PATHS = ["/health"] as const;

export function createApi(deps: { repo: RunRepo; logger?: Logger }) {
  const logger = deps.logger ?? console;
  const routes: Record<string, Partial<Record<string, Route>>> = {
    "/health": { GET: (req) => getHealth(deps.repo, req.requestId, logger) },
  };

  const error = (
    statusCode: number,
    code: ApiError["error"]["code"],
    message: string,
    requestId: string,
    headers?: Record<string, string>,
  ): RouteResult => ({
    statusCode,
    headers,
    body: ApiErrorSchema.parse({ error: { code, message }, requestId }),
  });

  async function route(request: ApiRequest): Promise<RouteResult> {
    const methods = routes[request.path];
    if (!methods) {
      return error(404, "not-found", "No such route", request.requestId);
    }
    const handler = methods[request.method];
    if (!handler) {
      const allow = Object.keys(methods).join(", ");
      return error(
        405,
        "method-not-allowed",
        `Use ${allow}`,
        request.requestId,
        {
          allow,
        },
      );
    }
    return handler(request);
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
        result = error(500, "internal", "Unexpected error", request.requestId);
      }
      logger.info({
        msg: "request",
        requestId: request.requestId,
        method: request.method,
        path: request.path,
        status: result.statusCode,
        durationMs: Date.now() - started,
      });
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
