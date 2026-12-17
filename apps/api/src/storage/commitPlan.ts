import {
  TransactWriteCommand,
  type DynamoDBDocumentClient,
} from "@aws-sdk/lib-dynamodb";
import type {
  ApprovalReceipt,
  PlanApprovalMark,
} from "../../../../packages/contracts/src/index";
import {
  entityItems,
  eventItems,
  metaItem,
  planSk,
  plansPk,
  receiptItem,
  runPk,
  type Item,
  type StoredRun,
} from "./runItems";

/**
 * Approving a plan is one DynamoDB transaction. Every write in it is
 * conditioned on the records being as they were read, so either all of the
 * approval is saved or none of it:
 *
 *   0  META          Put, the run is still at the version read (optimistic lock)
 *   1  PLAN#<id>     Update, the proposal exists and no plan of it was approved
 *   2  RECEIPT#<key> Put, the idempotency key was never used
 *   3… STOCK#…       Put, available, reserved and stored are still as read
 *      SHIPMENT#…    Put, status still as read (or a new shipment: not there yet)
 *      VEHICLE#…     Put, status and place still as read
 *      ORDER#…, DISRUPTION#…  Put, the item still exists
 *      EVENT#…       Put, the sequence number was never used
 *
 * The version check alone would catch any concurrent change; the conditions
 * on each record make each write state what it expects to replace.
 */

/** The idempotency key was used by a request that committed first. */
export class ReceiptExistsError extends Error {
  constructor(receiptId: string) {
    super(`Receipt ${receiptId} already exists`);
    this.name = "ReceiptExistsError";
  }
}

/** Everything one approval writes. */
export interface PlanCommit {
  previous: StoredRun;
  next: StoredRun;
  planId: string;
  mark: PlanApprovalMark;
  receipt: ApprovalReceipt;
}

/** DynamoDB transactions accept at most 100 operations. */
const MAX_OPS = 100;

/** Indexes of the writes whose failures mean something specific. */
export const COMMIT_INDEX = { meta: 0, plan: 1, receipt: 2 } as const;

type Condition = {
  ConditionExpression: string;
  ExpressionAttributeNames?: Record<string, string>;
  ExpressionAttributeValues?: Record<string, unknown>;
};

/** The condition a changed entity item is written under, from the item as read. */
export function recordCondition(before: Item | undefined): Condition {
  if (!before) return { ConditionExpression: "attribute_not_exists(PK)" };
  const data = before.data as Record<string, unknown>;
  const equal = (fields: string[]): Condition => ({
    ConditionExpression: fields
      .map((f, i) => `#data.#f${i} = :v${i}`)
      .join(" AND "),
    ExpressionAttributeNames: Object.fromEntries([
      ["#data", "data"],
      ...fields.map((f, i) => [`#f${i}`, f]),
    ]),
    ExpressionAttributeValues: Object.fromEntries(
      fields.map((f, i) => [`:v${i}`, data[f]]),
    ),
  });
  if (before.SK.startsWith("STOCK#")) {
    return equal(["available", "reserved", "stored"]);
  }
  if (before.SK.startsWith("SHIPMENT#")) return equal(["status"]);
  if (before.SK.startsWith("VEHICLE#")) return equal(["status", "locationId"]);
  return { ConditionExpression: "attribute_exists(PK)" };
}

/** The transaction's operations, in COMMIT_INDEX order. */
export function commitPlanOps(tableName: string, c: PlanCommit) {
  const { previous, next } = c;
  const PK = runPk(next.meta.runId);
  const before = new Map(entityItems(previous).map((i) => [i.SK, i]));
  const after = entityItems(next);
  const afterKeys = new Set(after.map((i) => i.SK));
  const puts = after.filter(
    (i) => JSON.stringify(before.get(i.SK)) !== JSON.stringify(i),
  );
  const deletes = [...before.keys()].filter((sk) => !afterKeys.has(sk));
  const events = next.events.filter((e) => e.seq > previous.meta.eventSeq);

  const ops = [
    {
      Put: {
        TableName: tableName,
        Item: metaItem(next),
        ConditionExpression: "#meta.#version = :expected",
        ExpressionAttributeNames: {
          "#meta": "meta",
          "#version": "stateVersion",
        },
        ExpressionAttributeValues: { ":expected": previous.meta.stateVersion },
      },
    },
    {
      Update: {
        TableName: tableName,
        Key: { PK: plansPk(next.meta.runId), SK: planSk(c.planId) },
        UpdateExpression: "SET #approval = :approval",
        ConditionExpression:
          "attribute_exists(PK) AND attribute_not_exists(#approval)",
        ExpressionAttributeNames: { "#approval": "approval" },
        ExpressionAttributeValues: { ":approval": c.mark },
      },
    },
    {
      Put: {
        TableName: tableName,
        Item: receiptItem(next, c.receipt),
        ConditionExpression: "attribute_not_exists(PK)",
      },
    },
    ...puts.map((Item) => ({
      Put: {
        TableName: tableName,
        Item,
        ...recordCondition(before.get(Item.SK)),
      },
    })),
    ...deletes.map((SK) => ({
      Delete: {
        TableName: tableName,
        Key: { PK, SK },
        ConditionExpression: "attribute_exists(PK)",
      },
    })),
    ...eventItems(next, events).map((Item) => ({
      Put: {
        TableName: tableName,
        Item,
        ConditionExpression: "attribute_not_exists(PK)",
      },
    })),
  ];
  if (ops.length > MAX_OPS) {
    throw new Error(
      `Approval needs ${ops.length} writes; one transaction holds ${MAX_OPS}`,
    );
  }
  return ops;
}

/**
 * Sends the approval transaction. Throws ReceiptExistsError when the same
 * idempotency key committed first, and ConflictError (via `conflict`) when
 * anything else changed: the run's version, the proposal, or a record.
 */
export async function commitPlanDynamo(
  client: DynamoDBDocumentClient,
  tableName: string,
  c: PlanCommit,
  conflict: (runId: string) => Error,
): Promise<void> {
  try {
    await client.send(
      new TransactWriteCommand({ TransactItems: commitPlanOps(tableName, c) }),
    );
  } catch (error) {
    const reasons = (error as { CancellationReasons?: { Code?: string }[] })
      .CancellationReasons;
    if (!reasons) throw error;
    if (reasons[COMMIT_INDEX.receipt]?.Code === "ConditionalCheckFailed") {
      throw new ReceiptExistsError(c.receipt.receiptId);
    }
    // A failed condition, or another transaction on the same items.
    if (
      reasons.some(
        (r) =>
          r.Code === "ConditionalCheckFailed" ||
          r.Code === "TransactionConflict",
      )
    ) {
      throw conflict(c.next.meta.runId);
    }
    throw error;
  }
}
