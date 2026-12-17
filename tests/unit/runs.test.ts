import { describe, it, expect } from "vitest";
import {
  ApiErrorSchema,
  CreatedRunSchema,
  RunViewSchema,
} from "../../packages/contracts/src/index";
import { createApi, type Logger } from "../../apps/api/src/app";
import { MemoryRunRepo } from "../../apps/api/src/storage/runRepo";
import { hashToken } from "../../apps/api/src/routes/runs";

const silent: Logger = { info: () => {}, error: () => {} };

function setup(opts: { runsPerDay?: number; start?: string } = {}) {
  let now = new Date(opts.start ?? "2026-12-18T00:30:00.000Z");
  const repo = new MemoryRunRepo(null);
  const api = createApi({
    repo,
    logger: silent,
    now: () => now,
    runsPerDay: opts.runsPerDay,
  });
  let n = 0;
  const call = (
    method: string,
    path: string,
    init: { body?: string; token?: string } = {},
  ) =>
    api.handle({
      method,
      path,
      requestId: `req-${++n}`,
      headers: init.token ? { "x-run-token": init.token } : {},
      body: init.body,
    });
  const create = async () => {
    const res = await call("POST", "/runs", {
      body: JSON.stringify({ fixture: "winter-corridor" }),
    });
    return { res, created: CreatedRunSchema.parse(JSON.parse(res.body)) };
  };
  return {
    repo,
    call,
    create,
    advance: (ms: number) => (now = new Date(now.getTime() + ms)),
  };
}

const errorCode = (body: string) =>
  ApiErrorSchema.parse(JSON.parse(body)).error.code;

describe("POST /runs", () => {
  it("creates a run from the fixture and returns its token once", async () => {
    const { create } = setup();
    const { res, created } = await create();
    expect(res.statusCode).toBe(201);
    expect(created.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(created.run.fixtureId).toBe("winter-corridor");
    expect(created.run.stateVersion).toBe(1);
    expect(created.run.expiresAt).toBe("2026-12-19T00:30:00.000Z");
    expect(created.run.inventory[0]?.total).toBe(810);
  });

  it("stores only the token's hash", async () => {
    const { create, repo } = setup();
    const { created } = await create();
    const stored = await repo.getRun(created.run.runId);
    expect(stored?.meta.tokenHash).toBe(hashToken(created.token));
    expect(JSON.stringify(stored)).not.toContain(created.token);
  });

  it.each([
    ["not JSON", "{"],
    ["missing fixture", "{}"],
    ["unknown fixture", '{"fixture":"atlantis"}'],
    ["extra fields", '{"fixture":"winter-corridor","admin":true}'],
  ])("rejects %s with 400", async (_name, body) => {
    const { call } = setup();
    const res = await call("POST", "/runs", { body });
    expect(res.statusCode).toBe(400);
    expect(errorCode(res.body)).toBe("bad-request");
  });

  it("rejects an oversized body", async () => {
    const { call } = setup();
    const res = await call("POST", "/runs", { body: "x".repeat(10_001) });
    expect(res.statusCode).toBe(400);
  });

  it("enforces the daily run limit with 429", async () => {
    const { create, call } = setup({ runsPerDay: 2 });
    await create();
    await create();
    const res = await call("POST", "/runs", {
      body: '{"fixture":"winter-corridor"}',
    });
    expect(res.statusCode).toBe(429);
    expect(errorCode(res.body)).toBe("run-limit");
  });

  it("starts a new quota on the next UTC day", async () => {
    const { create, advance } = setup({ runsPerDay: 1 });
    await create();
    advance(24 * 60 * 60 * 1000);
    const { res } = await create();
    expect(res.statusCode).toBe(201);
  });
});

describe("GET /runs/{id}", () => {
  it("returns the same run for its token, as a refresh would", async () => {
    const { create, call } = setup();
    const { created } = await create();
    const res = await call("GET", `/runs/${created.run.runId}`, {
      token: created.token,
    });
    expect(res.statusCode).toBe(200);
    expect(RunViewSchema.parse(JSON.parse(res.body))).toEqual(created.run);
  });

  it("requires a token", async () => {
    const { create, call } = setup();
    const { created } = await create();
    const res = await call("GET", `/runs/${created.run.runId}`);
    expect(res.statusCode).toBe(401);
  });

  it("rejects a wrong token with 403", async () => {
    const { create, call } = setup();
    const { created } = await create();
    const res = await call("GET", `/runs/${created.run.runId}`, {
      token: "x".repeat(43),
    });
    expect(res.statusCode).toBe(403);
    expect(errorCode(res.body)).toBe("forbidden");
  });

  it("keeps two runs isolated: one run's token cannot open the other", async () => {
    const { create, call } = setup();
    const first = (await create()).created;
    const second = (await create()).created;
    expect(first.run.runId).not.toBe(second.run.runId);
    const crossed = await call("GET", `/runs/${second.run.runId}`, {
      token: first.token,
    });
    expect(crossed.statusCode).toBe(403);
  });

  it("returns 404 for an unknown or malformed run ID", async () => {
    const { call } = setup();
    const unknown = await call(
      "GET",
      "/runs/00000000-0000-4000-8000-000000000000",
      {
        token: "t",
      },
    );
    expect(unknown.statusCode).toBe(404);
    const malformed = await call("GET", "/runs/RUN-1", { token: "t" });
    expect(malformed.statusCode).toBe(404);
  });

  it("treats an expired run as gone even before TTL deletes it", async () => {
    const { create, call, advance } = setup();
    const { created } = await create();
    advance(24 * 60 * 60 * 1000);
    const res = await call("GET", `/runs/${created.run.runId}`, {
      token: created.token,
    });
    expect(res.statusCode).toBe(404);
  });

  it("returns 405 for the wrong method", async () => {
    const { call } = setup();
    const res = await call(
      "DELETE",
      "/runs/00000000-0000-4000-8000-000000000000",
    );
    expect(res.statusCode).toBe(405);
    expect(res.headers.allow).toBe("GET");
  });

  it("answers CORS preflight with 204 on API paths without touching storage", async () => {
    const { call } = setup();
    const create = await call("OPTIONS", "/runs");
    expect(create.statusCode).toBe(204);
    expect(create.body).toBe("");
    expect(create.headers.allow).toBe("POST, OPTIONS");
    expect(create.headers["content-type"]).toBeUndefined();
    const read = await call(
      "OPTIONS",
      "/runs/00000000-0000-4000-8000-000000000000",
    );
    expect(read.statusCode).toBe(204);
    expect(read.headers.allow).toBe("GET, OPTIONS");
  });

  it("still returns 404 for OPTIONS on unknown paths", async () => {
    const { call } = setup();
    const res = await call("OPTIONS", "/nope");
    expect(res.statusCode).toBe(404);
  });
});
