import { describe, it, expect, vi } from "vitest";
import {
  ApiErrorSchema,
  HealthSchema,
} from "../../packages/contracts/src/index";
import { createApi, type Logger } from "../../apps/api/src/app";
import {
  MemoryRunRepo,
  type RunRepo,
} from "../../apps/api/src/storage/runRepo";

const silent: Logger = { info: () => {}, error: () => {} };
const seeded = { version: "cp02-test", seededAt: "2026-12-17T10:00:00.000Z" };

function call(repo: RunRepo, method = "GET", path = "/health") {
  return createApi({ repo, logger: silent }).handle({
    method,
    path,
    requestId: "req-1",
    headers: {},
  });
}

describe("GET /health", () => {
  it("returns the seeded version with JSON headers and the request ID", async () => {
    const res = await call(new MemoryRunRepo(seeded));
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("application/json");
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.headers["x-request-id"]).toBe("req-1");
    expect(HealthSchema.parse(JSON.parse(res.body))).toEqual({
      service: "frostroute",
      status: "ok",
      version: "cp02-test",
      seededAt: seeded.seededAt,
      build: "local",
      storage: "memory",
      requestId: "req-1",
    });
  });

  it("returns an explicit unavailable state when the record is missing", async () => {
    const res = await call(new MemoryRunRepo(null));
    expect(res.statusCode).toBe(503);
    expect(JSON.parse(res.body)).toMatchObject({
      status: "unavailable",
      reason: "version-record-missing",
    });
  });

  it("reports a malformed stored record as invalid, not as healthy", async () => {
    const res = await call(new MemoryRunRepo({ version: "", seededAt: "x" }));
    expect(res.statusCode).toBe(503);
    expect(JSON.parse(res.body)).toMatchObject({
      reason: "version-record-invalid",
    });
  });

  it("reports a failing storage read as unreachable and logs it", async () => {
    const logger = { info: vi.fn(), error: vi.fn() };
    const failing = new MemoryRunRepo(seeded);
    failing.getVersion = () => Promise.reject(new Error("timeout"));
    const res = await createApi({ repo: failing, logger }).handle({
      method: "GET",
      path: "/health",
      requestId: "req-2",
      headers: {},
    });
    expect(res.statusCode).toBe(503);
    expect(JSON.parse(res.body)).toMatchObject({
      reason: "storage-unreachable",
    });
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ requestId: "req-2" }),
    );
  });
});

describe("routing", () => {
  it("returns 404 JSON for an unknown path", async () => {
    const res = await call(new MemoryRunRepo(seeded), "GET", "/nope");
    expect(res.statusCode).toBe(404);
    expect(ApiErrorSchema.parse(JSON.parse(res.body)).error.code).toBe(
      "not-found",
    );
  });

  it("returns 405 with an Allow header for the wrong method", async () => {
    const res = await call(new MemoryRunRepo(seeded), "POST", "/health");
    expect(res.statusCode).toBe(405);
    expect(res.headers.allow).toBe("GET");
  });

  it("logs one request line with status and duration", async () => {
    const logger = { info: vi.fn(), error: vi.fn() };
    await createApi({ repo: new MemoryRunRepo(seeded), logger }).handle({
      method: "GET",
      path: "/health",
      requestId: "req-3",
      headers: {},
    });
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({
        msg: "request",
        requestId: "req-3",
        status: 200,
        durationMs: expect.any(Number),
      }),
    );
  });
});

describe("health contract", () => {
  it.each([
    {},
    { service: "other", status: "ok" },
    { service: "frostroute", status: "down" },
    {
      service: "frostroute",
      status: "ok",
      version: "v",
      seededAt: "2026-12-17T10:00:00.000Z",
      storage: "memory",
      requestId: "r",
      extra: true,
    },
  ])("rejects malformed response %o", (payload) => {
    expect(HealthSchema.safeParse(payload).success).toBe(false);
  });
});
