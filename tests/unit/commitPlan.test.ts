import { describe, expect, it, vi } from "vitest";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  DynamoDBDocumentClient,
  GetCommand,
  TransactWriteCommand,
} from "@aws-sdk/lib-dynamodb";
import {
  CreatedRunSchema,
  PlanProposalSchema,
} from "../../packages/contracts/src/index";
import { createApi } from "../../apps/api/src/app";
import {
  ConflictError,
  DynamoRunRepo,
  MemoryRunRepo,
  ReceiptExistsError,
  type PlanCommit,
} from "../../apps/api/src/storage/runRepo";
import { commitPlanOps } from "../../apps/api/src/storage/commitPlan";
import {
  itemsToRun,
  planItem,
  receiptItem,
  runToItems,
} from "../../apps/api/src/storage/runItems";

/**
 * The approval transaction as DynamoDB receives it, with a mocked client:
 * which items it writes, the condition on each, and how a cancelled
 * transaction is reported. The commit is a real one, captured from an
 * approval of the corridor's warehouse substitution.
 */

class CapturingRepo extends MemoryRunRepo {
  commits: PlanCommit[] = [];
  override async commitPlan(c: PlanCommit) {
    this.commits.push(structuredClone(c));
    return super.commitPlan(c);
  }
}

async function realCommit(): Promise<PlanCommit> {
  let now = new Date("2026-12-18T00:30:00.000Z");
  const repo = new CapturingRepo(null);
  const api = createApi({
    repo,
    logger: { info: () => {}, error: () => {} },
    now: () => now,
  });
  let n = 0;
  const call = async (path: string, body: unknown, token?: string) =>
    JSON.parse(
      (
        await api.handle({
          method: "POST",
          path,
          requestId: `req-${++n}`,
          headers: token ? { "x-run-token": token } : {},
          body: JSON.stringify(body),
        })
      ).body,
    ) as unknown;
  const created = CreatedRunSchema.parse(
    await call("/runs", { fixture: "winter-corridor" }),
  );
  const { token } = created;
  const path = `/runs/${created.run.runId}`;
  await call(
    `${path}/events`,
    {
      eventId: "11111111-1111-4111-8111-111111111111",
      kind: "fog",
      zoneId: "FOG-AGE",
      startMinute: 0,
      endMinute: 400,
      effect: { type: "closure" },
      expectedVersion: 1,
    },
    token,
  );
  await call(`${path}/clock`, { action: "play", expectedVersion: 2 }, token);
  now = new Date(now.getTime() + 6_000);
  await call(`${path}/clock`, { action: "pause", expectedVersion: 3 }, token);
  const proposal = PlanProposalSchema.parse(
    await call(`${path}/plans`, { expectedVersion: 4 }, token),
  );
  await call(
    `${path}/plans/${proposal.planId}/approve`,
    {
      idempotencyKey: "22222222-2222-4222-8222-222222222222",
      optionId: "substitute:SHP-1:WH-B:WH-D",
      expectedVersion: 4,
    },
    token,
  );
  expect(repo.commits).toHaveLength(1);
  return repo.commits[0]!;
}

const client = () =>
  DynamoDBDocumentClient.from(
    new DynamoDBClient({
      region: "ap-southeast-2",
      credentials: { accessKeyId: "test", secretAccessKey: "test" },
    }),
  );

const cancelled = (codes: (string | undefined)[]) =>
  Object.assign(new Error("cancelled"), {
    name: "TransactionCanceledException",
    CancellationReasons: codes.map((Code) => (Code ? { Code } : {})),
  });

describe("approval transaction", () => {
  it("writes the change, the version, the approval mark, the receipt and the audit event in one transaction, each conditioned", async () => {
    const c = await realCommit();
    const ddb = client();
    const send = vi
      .spyOn(ddb, "send")
      .mockImplementation(async () => ({}) as never);
    await new DynamoRunRepo(ddb, "tbl").commitPlan(c);
    expect(send).toHaveBeenCalledTimes(1);
    const command = send.mock.calls[0]![0] as TransactWriteCommand;
    expect(command).toBeInstanceOf(TransactWriteCommand);
    const ops = command.input.TransactItems!;
    const PK = `RUN#${c.next.meta.runId}`;

    // 0: optimistic lock on the version read.
    expect(ops[0]!.Put).toMatchObject({
      Item: { PK, SK: "META" },
      ConditionExpression: "#meta.#version = :expected",
      ExpressionAttributeValues: { ":expected": c.previous.meta.stateVersion },
    });
    expect(
      (ops[0]!.Put!.Item as { meta: { stateVersion: number } }).meta
        .stateVersion,
    ).toBe(c.previous.meta.stateVersion + 1);
    // 1: the proposal exists and was never approved.
    expect(ops[1]!.Update).toMatchObject({
      Key: { PK: `${PK}#PLANS`, SK: `PLAN#${c.planId}` },
      UpdateExpression: "SET #approval = :approval",
      ConditionExpression:
        "attribute_exists(PK) AND attribute_not_exists(#approval)",
      ExpressionAttributeValues: { ":approval": c.mark },
    });
    // 2: the receipt, under the idempotency key, never written before.
    expect(ops[2]!.Put).toMatchObject({
      Item: {
        PK,
        SK: `RECEIPT#${c.receipt.receiptId}`,
        expiresAt: c.next.meta.expiresAt,
        data: c.receipt,
      },
      ConditionExpression: "attribute_not_exists(PK)",
    });

    const bySk = new Map(
      ops.slice(3).map((o) => [String(o.Put?.Item?.SK), o.Put!]),
    );
    // Kanpur's stock row: written only if it still holds what was read.
    const stock = bySk.get("STOCK#WH-D#SKU-BLANKET")!;
    expect(stock.Item!.data).toMatchObject({ available: 50, reserved: 100 });
    expect(stock.ConditionExpression).toBe(
      "#data.#f0 = :v0 AND #data.#f1 = :v1 AND #data.#f2 = :v2",
    );
    expect(stock.ExpressionAttributeNames).toEqual({
      "#data": "data",
      "#f0": "available",
      "#f1": "reserved",
      "#f2": "stored",
    });
    expect(stock.ExpressionAttributeValues).toEqual({
      ":v0": 150,
      ":v1": 0,
      ":v2": 0,
    });
    // The diverted shipment: still in transit as read.
    const diverted = bySk.get("SHIPMENT#SHP-1")!;
    expect(diverted.ConditionExpression).toBe("#data.#f0 = :v0");
    expect(diverted.ExpressionAttributeValues).toEqual({
      ":v0": "in-transit",
    });
    // The new supply shipment: must not exist yet.
    const supplyId = c.receipt.shipmentIds.find((id) => id !== "SHP-1")!;
    expect(bySk.get(`SHIPMENT#${supplyId}`)!.ConditionExpression).toBe(
      "attribute_not_exists(PK)",
    );
    // The audit event, under a sequence number never used.
    const audit = [...bySk.entries()].find(
      ([sk, put]) =>
        sk.startsWith("EVENT#") &&
        (put.Item!.data as { kind: string }).kind === "approved",
    );
    expect(audit?.[1].ConditionExpression).toBe("attribute_not_exists(PK)");
    // Nothing else: untouched rows are not rewritten.
    expect(bySk.has("STOCK#WH-A#SKU-BLANKET")).toBe(false);
    expect(ops.every((o) => o.Put || o.Update || o.Delete)).toBe(true);
    expect(ops.length).toBeLessThanOrEqual(100);
  });

  it("reports a used idempotency key as ReceiptExistsError", async () => {
    const c = await realCommit();
    const ddb = client();
    vi.spyOn(ddb, "send").mockImplementation(async () => {
      throw cancelled([undefined, undefined, "ConditionalCheckFailed"]);
    });
    await expect(
      new DynamoRunRepo(ddb, "tbl").commitPlan(c),
    ).rejects.toBeInstanceOf(ReceiptExistsError);
  });

  it("reports a moved version, an approved proposal, a changed record or a concurrent transaction as ConflictError", async () => {
    const c = await realCommit();
    const length = commitPlanOps("tbl", c).length;
    for (const [index, code] of [
      [0, "ConditionalCheckFailed"],
      [1, "ConditionalCheckFailed"],
      [length - 1, "ConditionalCheckFailed"],
      [3, "TransactionConflict"],
    ] as const) {
      const codes: (string | undefined)[] = Array.from(
        { length },
        () => "None",
      );
      codes[index] = code;
      const ddb = client();
      vi.spyOn(ddb, "send").mockImplementation(async () => {
        throw cancelled(codes);
      });
      await expect(
        new DynamoRunRepo(ddb, "tbl").commitPlan(c),
      ).rejects.toBeInstanceOf(ConflictError);
    }
  });

  it("passes other failures through unchanged", async () => {
    const c = await realCommit();
    const ddb = client();
    const boom = new Error("throttled");
    vi.spyOn(ddb, "send").mockImplementation(async () => {
      throw boom;
    });
    await expect(new DynamoRunRepo(ddb, "tbl").commitPlan(c)).rejects.toBe(
      boom,
    );
  });

  it("reads receipts back with the run, and the approval mark with the proposal", async () => {
    const c = await realCommit();
    const items = [...runToItems(c.next), receiptItem(c.next, c.receipt)];
    expect(itemsToRun(c.next.meta.runId, items)?.receipts).toEqual([c.receipt]);

    const ddb = client();
    const proposal = PlanProposalSchema.parse({
      planId: c.planId,
      runId: c.next.meta.runId,
      requestId: "req-5",
      stateVersion: 4,
      minute: 60,
      createdAt: "2026-12-18T00:30:06.000Z",
      expiresAt: "2026-12-18T00:45:06.000Z",
      rateCardId: "corridor",
      penalties: [],
      evaluated: 0,
      orders: [],
    });
    const send = vi.spyOn(ddb, "send").mockImplementation(async () => ({
      Item: { ...planItem(proposal, c.next.meta.expiresAt), approval: c.mark },
      $metadata: {},
    }));
    const stored = await new DynamoRunRepo(ddb, "tbl").getStoredPlan(
      c.next.meta.runId,
      c.planId,
    );
    expect(stored).toEqual({ proposal, approval: c.mark });
    expect((send.mock.calls[0]![0] as GetCommand).input.ConsistentRead).toBe(
      true,
    );
  });

  it("in memory, refuses the whole commit when any condition fails, leaving the run as it was", async () => {
    const c = await realCommit();
    const repo = new MemoryRunRepo(null);
    await repo.createRun(c.previous, {
      day: "2026-12-18",
      max: 10,
      counterExpiresAt: 2_000_000_000,
    });
    // No stored proposal: the approval mark's condition fails.
    await expect(repo.commitPlan(c)).rejects.toBeInstanceOf(ConflictError);
    const run = await repo.getRun(c.previous.meta.runId);
    expect(run?.meta.stateVersion).toBe(c.previous.meta.stateVersion);
    expect(run?.snapshot).toEqual(c.previous.snapshot);
    expect(run?.receipts).toBeUndefined();
  });
});
