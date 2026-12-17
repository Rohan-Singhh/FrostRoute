import { describe, it, expect, vi, afterEach } from "vitest";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  DynamoDBDocumentClient,
  GetCommand,
  QueryCommand,
  TransactWriteCommand,
} from "@aws-sdk/lib-dynamodb";
import {
  ConflictError,
  DynamoRunRepo,
  InvalidRecordError,
  RunLimitError,
  VERSION_KEY,
} from "../../apps/api/src/storage/runRepo";
import { applyCommand } from "../../apps/api/src/routes/runs";
import type { PlanProposal } from "../../packages/contracts/src/index";
import {
  itemsToRun,
  planItem,
  runToItems,
  CorruptRunError,
  type StoredRun,
} from "../../apps/api/src/storage/runItems";
import { loadFixture } from "../../apps/api/src/fixtures";
import { handler } from "../../apps/api/src/handler";

function repoReturning(item: Record<string, unknown> | undefined) {
  const client = DynamoDBDocumentClient.from(
    new DynamoDBClient({
      region: "ap-southeast-2",
      credentials: { accessKeyId: "test", secretAccessKey: "test" },
    }),
  );
  const send = vi
    .spyOn(client, "send")
    .mockImplementation(async () => ({ Item: item, $metadata: {} }));
  return { repo: new DynamoRunRepo(client, "frostroute-test"), send };
}

describe("DynamoRunRepo", () => {
  it("reads the version key with a consistent read", async () => {
    const { repo, send } = repoReturning({
      ...VERSION_KEY,
      version: "abc123",
      seededAt: "2026-12-17T10:00:00.000Z",
    });
    await expect(repo.getVersion()).resolves.toEqual({
      version: "abc123",
      seededAt: "2026-12-17T10:00:00.000Z",
    });
    const command = send.mock.calls[0]?.[0];
    expect(command).toBeInstanceOf(GetCommand);
    expect((command as GetCommand).input).toEqual({
      TableName: "frostroute-test",
      Key: { PK: "SYSTEM", SK: "VERSION" },
      ConsistentRead: true,
    });
  });

  it("returns null when the record is missing", async () => {
    await expect(
      repoReturning(undefined).repo.getVersion(),
    ).resolves.toBeNull();
  });

  it("throws InvalidRecordError for a malformed record", async () => {
    const { repo } = repoReturning({ ...VERSION_KEY, version: 42 });
    await expect(repo.getVersion()).rejects.toBeInstanceOf(InvalidRecordError);
  });
});

describe("Lambda handler", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("returns a JSON 500 with the request ID when the table is not configured", async () => {
    vi.stubEnv("TABLE_NAME", "");
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await handler(
      {
        rawPath: "/health",
        requestContext: { http: { method: "GET" } },
      } as Parameters<typeof handler>[0],
      { awsRequestId: "lambda-req-1" },
    );
    expect(res.statusCode).toBe(500);
    expect(res.headers?.["x-request-id"]).toBe("lambda-req-1");
    expect(JSON.parse(res.body ?? "")).toMatchObject({
      error: { code: "internal" },
      requestId: "lambda-req-1",
    });
    errors.mockRestore();
  });
});

function sampleRun(): StoredRun {
  return {
    meta: {
      runId: "3f1c2a9e-8b7d-4c6e-9a5b-1d2e3f4a5b6c",
      fixtureId: "winter-corridor",
      title: "t",
      provenance: "p",
      clockStartLabel: "05:00 IST",
      createdAt: "2026-12-18T00:00:00.000Z",
      expiresAt: 1797552000,
      tokenHash: "a".repeat(64),
      stateVersion: 1,
      clock: {
        anchorMinute: 0,
        anchorAt: "2026-12-18T00:00:00.000Z",
        speed: 10,
        running: false,
      },
      settledMinute: 0,
      eventSeq: 0,
    },
    snapshot: structuredClone(loadFixture("winter-corridor")!.snapshot),
    events: [],
  };
}

function bareClient() {
  return DynamoDBDocumentClient.from(
    new DynamoDBClient({
      region: "ap-southeast-2",
      credentials: { accessKeyId: "test", secretAccessKey: "test" },
    }),
  );
}

const quota = { day: "2026-12-18", max: 200, counterExpiresAt: 1797638400 };

describe("run items", () => {
  it("round-trips a run through its partition items", () => {
    const run = sampleRun();
    const items = runToItems(run);
    expect(items.map((i) => i.SK)).toEqual([
      "META",
      "VEHICLE#TRK-1",
      "VEHICLE#TRK-2",
      "VEHICLE#TRK-3",
      "VEHICLE#TRK-4",
      "STOCK#WH-A#SKU-BLANKET",
      "STOCK#WH-B#SKU-BLANKET",
      "STOCK#WH-D#SKU-BLANKET",
      "ORDER#ORD-1",
      "ORDER#ORD-2",
      "SHIPMENT#SHP-1",
      "SHIPMENT#SHP-2",
    ]);
    expect(new Set(items.map((i) => i.PK))).toEqual(
      new Set([`RUN#${run.meta.runId}`]),
    );
    expect(items.every((i) => i.expiresAt === run.meta.expiresAt)).toBe(true);
    // DynamoDB returns items in sort-key order, not insertion order.
    const shuffled = [...items].reverse();
    expect(itemsToRun(run.meta.runId, shuffled)).toEqual(run);
  });

  it("returns null without a META item and rejects corrupt entities", () => {
    const run = sampleRun();
    const items = runToItems(run);
    expect(itemsToRun(run.meta.runId, items.slice(1))).toBeNull();
    const broken = items.map((i) =>
      i.SK === "ORDER#ORD-1" ? { ...i, data: { id: "ORD-1" } } : i,
    );
    expect(() => itemsToRun(run.meta.runId, broken)).toThrow(CorruptRunError);
  });
});

describe("DynamoRunRepo runs", () => {
  it("writes the run and the quota counter in one transaction", async () => {
    const client = bareClient();
    const send = vi
      .spyOn(client, "send")
      .mockImplementation(async () => ({ $metadata: {} }));
    await new DynamoRunRepo(client, "tbl").createRun(sampleRun(), quota);
    expect(send).toHaveBeenCalledTimes(1);
    const input = (send.mock.calls[0]![0] as TransactWriteCommand).input;
    const ops = input.TransactItems!;
    expect(ops).toHaveLength(13);
    expect(ops[0]!.Update).toMatchObject({
      Key: { PK: "SYSTEM", SK: "RUNS#2026-12-18" },
      ConditionExpression: "attribute_not_exists(#count) OR #count < :max",
    });
    expect(
      ops
        .slice(1)
        .every(
          (op) => op.Put?.ConditionExpression === "attribute_not_exists(PK)",
        ),
    ).toBe(true);
  });

  it("maps a failed quota condition to RunLimitError", async () => {
    const client = bareClient();
    vi.spyOn(client, "send").mockImplementation(async () => {
      throw Object.assign(new Error("TransactionCanceledException"), {
        CancellationReasons: [
          { Code: "ConditionalCheckFailed" },
          { Code: "None" },
        ],
      });
    });
    await expect(
      new DynamoRunRepo(client, "tbl").createRun(sampleRun(), quota),
    ).rejects.toBeInstanceOf(RunLimitError);
  });

  it("rethrows other transaction failures", async () => {
    const client = bareClient();
    vi.spyOn(client, "send").mockImplementation(async () => {
      throw Object.assign(new Error("TransactionCanceledException"), {
        CancellationReasons: [
          { Code: "None" },
          { Code: "ConditionalCheckFailed" },
        ],
      });
    });
    await expect(
      new DynamoRunRepo(client, "tbl").createRun(sampleRun(), quota),
    ).rejects.not.toBeInstanceOf(RunLimitError);
  });

  it("reads every page of the run's partition with consistent reads", async () => {
    const run = sampleRun();
    const items = runToItems(run);
    const client = bareClient();
    const send = vi
      .spyOn(client, "send")
      .mockImplementationOnce(async () => ({
        Items: items.slice(0, 5),
        LastEvaluatedKey: { PK: items[4]!.PK, SK: items[4]!.SK },
        $metadata: {},
      }))
      .mockImplementationOnce(async () => ({
        Items: items.slice(5),
        $metadata: {},
      }));
    const loaded = await new DynamoRunRepo(client, "tbl").getRun(
      run.meta.runId,
    );
    expect(loaded).toEqual(run);
    expect(send).toHaveBeenCalledTimes(2);
    const first = (send.mock.calls[0]![0] as QueryCommand).input;
    expect(first).toMatchObject({
      TableName: "tbl",
      KeyConditionExpression: "PK = :pk",
      ExpressionAttributeValues: { ":pk": `RUN#${run.meta.runId}` },
      ConsistentRead: true,
    });
    expect(
      (send.mock.calls[1]![0] as QueryCommand).input.ExclusiveStartKey,
    ).toEqual({
      PK: items[4]!.PK,
      SK: items[4]!.SK,
    });
  });
});

describe("DynamoRunRepo.saveRun", () => {
  // Play, then pause 60 s later at 10 min/s: minute 600, SHP-2 departed and arrived.
  function playedRun() {
    const start = sampleRun();
    const playing = applyCommand(
      start,
      { action: "play", expectedVersion: 1 },
      new Date("2026-12-18T00:00:00.000Z"),
    )!;
    const paused = applyCommand(
      playing,
      { action: "pause", expectedVersion: 2 },
      new Date("2026-12-18T00:01:00.000Z"),
    )!;
    return { playing, paused };
  }

  it("writes META under a version check, only changed entities, and new events", async () => {
    const { playing, paused } = playedRun();
    const client = bareClient();
    const send = vi
      .spyOn(client, "send")
      .mockImplementation(async () => ({}) as never);
    await new DynamoRunRepo(client, "frostroute-test").saveRun(playing, paused);
    const ops = (send.mock.calls[0]![0] as TransactWriteCommand).input
      .TransactItems!;

    expect(ops[0]!.Put).toMatchObject({
      Item: { SK: "META", meta: { stateVersion: 3, settledMinute: 600 } },
      ConditionExpression: "#meta.#version = :expected",
      ExpressionAttributeValues: { ":expected": 2 },
    });
    const keys = ops.slice(1).map((o) => o.Put?.Item?.SK);
    // TRK-3 drove and returned idle elsewhere; WH-B's reservation left; SHP-2 was delivered.
    // Nothing else changed, so nothing else is written.
    expect(keys).toEqual([
      "VEHICLE#TRK-3",
      "STOCK#WH-B#SKU-BLANKET",
      "SHIPMENT#SHP-2",
      "EVENT#000002",
      "EVENT#000003",
      "EVENT#000004",
    ]);
    for (const event of ops.slice(4)) {
      expect(event.Put?.ConditionExpression).toBe("attribute_not_exists(PK)");
    }
  });

  it("deletes entities that no longer exist", async () => {
    const { playing } = playedRun();
    const next = structuredClone(playing);
    next.snapshot.shipments = next.snapshot.shipments.filter(
      (x) => x.id !== "SHP-2",
    );
    next.meta.stateVersion += 1;
    const client = bareClient();
    const send = vi
      .spyOn(client, "send")
      .mockImplementation(async () => ({}) as never);
    await new DynamoRunRepo(client, "frostroute-test").saveRun(playing, next);
    const ops = (send.mock.calls[0]![0] as TransactWriteCommand).input
      .TransactItems!;
    expect(ops.map((o) => o.Delete?.Key?.SK).filter(Boolean)).toEqual([
      "SHIPMENT#SHP-2",
    ]);
  });

  it("maps a failed version check to ConflictError", async () => {
    const { playing, paused } = playedRun();
    const client = bareClient();
    vi.spyOn(client, "send").mockImplementation(async () => {
      throw Object.assign(new Error("cancelled"), {
        name: "TransactionCanceledException",
        CancellationReasons: [{ Code: "ConditionalCheckFailed" }],
      });
    });
    await expect(
      new DynamoRunRepo(client, "frostroute-test").saveRun(playing, paused),
    ).rejects.toBeInstanceOf(ConflictError);
  });
});

describe("DynamoRunRepo plans", () => {
  const proposal = (): PlanProposal => ({
    planId: "7a1c2a9e-8b7d-4c6e-9a5b-1d2e3f4a5b6c",
    runId: sampleRun().meta.runId,
    requestId: "req-1",
    stateVersion: 4,
    minute: 60,
    createdAt: "2026-12-17T23:00:00.000Z",
    // 15 minutes later, before the run expires.
    expiresAt: "2026-12-17T23:15:00.000Z",
    rateCardId: "corridor",
    penalties: [],
    evaluated: 0,
    orders: [],
  });

  it("stores a proposal in the run's partition only while the run is at its version", async () => {
    const client = bareClient();
    const send = vi
      .spyOn(client, "send")
      .mockImplementation(async () => ({}) as never);
    const run = sampleRun();
    await new DynamoRunRepo(client, "tbl").savePlan(
      proposal(),
      run.meta.expiresAt,
    );
    const ops = (send.mock.calls[0]![0] as TransactWriteCommand).input
      .TransactItems!;
    expect(ops).toHaveLength(2);
    expect(ops[0]!.ConditionCheck).toMatchObject({
      Key: { PK: `RUN#${run.meta.runId}`, SK: "META" },
      ConditionExpression: "#meta.#version = :expected",
      ExpressionAttributeValues: { ":expected": 4 },
    });
    expect(ops[1]!.Put).toMatchObject({
      Item: {
        PK: `RUN#${run.meta.runId}#PLANS`,
        SK: "PLAN#7a1c2a9e-8b7d-4c6e-9a5b-1d2e3f4a5b6c",
        expiresAt: Date.parse("2026-12-17T23:15:00.000Z") / 1000,
        data: proposal(),
      },
      ConditionExpression: "attribute_not_exists(PK)",
    });
  });

  it("never lets a proposal outlive its run", () => {
    const item = planItem(
      { ...proposal(), expiresAt: "2030-01-01T00:00:00.000Z" },
      sampleRun().meta.expiresAt,
    );
    expect(item.expiresAt).toBe(sampleRun().meta.expiresAt);
  });

  it("maps a run that moved on to ConflictError", async () => {
    const client = bareClient();
    vi.spyOn(client, "send").mockImplementation(async () => {
      throw Object.assign(new Error("cancelled"), {
        name: "TransactionCanceledException",
        CancellationReasons: [{ Code: "ConditionalCheckFailed" }],
      });
    });
    await expect(
      new DynamoRunRepo(client, "tbl").savePlan(proposal(), 1797552000),
    ).rejects.toBeInstanceOf(ConflictError);
  });

  it("reads a proposal back by planId with a consistent read", async () => {
    const run = sampleRun();
    const { repo, send } = repoReturning(
      planItem(proposal(), run.meta.expiresAt),
    );
    await expect(
      repo.getPlan(run.meta.runId, proposal().planId),
    ).resolves.toEqual(proposal());
    expect((send.mock.calls[0]![0] as GetCommand).input).toEqual({
      TableName: "frostroute-test",
      Key: {
        PK: `RUN#${run.meta.runId}#PLANS`,
        SK: "PLAN#7a1c2a9e-8b7d-4c6e-9a5b-1d2e3f4a5b6c",
      },
      ConsistentRead: true,
    });
    await expect(
      repoReturning(undefined).repo.getPlan(run.meta.runId, "x"),
    ).resolves.toBeNull();
  });

  it("leaves proposals out when it reads the run: they have their own partition", async () => {
    const run = sampleRun();
    const client = bareClient();
    const send = vi.spyOn(client, "send").mockImplementation(async () => ({
      Items: runToItems(run),
      $metadata: {},
    }));
    await new DynamoRunRepo(client, "tbl").getRun(run.meta.runId);
    const input = (send.mock.calls[0]![0] as QueryCommand).input;
    expect(input).toMatchObject({
      KeyConditionExpression: "PK = :pk",
      ExpressionAttributeValues: { ":pk": `RUN#${run.meta.runId}` },
    });
    // DynamoDB refuses a filter on a key attribute, so the query has none.
    expect(input.FilterExpression).toBeUndefined();
    expect(planItem(proposal(), run.meta.expiresAt).PK).not.toBe(
      `RUN#${run.meta.runId}`,
    );
  });
});
