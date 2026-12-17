import {
  GetCommand,
  QueryCommand,
  TransactWriteCommand,
  type DynamoDBDocumentClient,
} from "@aws-sdk/lib-dynamodb";
import {
  VersionRecordSchema,
  type PlanProposal,
  type StorageKind,
  type VersionRecord,
} from "../../../../packages/contracts/src/index";
import {
  commitPlanDynamo,
  ReceiptExistsError,
  type PlanCommit,
} from "./commitPlan";
import {
  entityItems,
  eventItems,
  itemToStoredPlan,
  itemsToRun,
  metaItem,
  planItem,
  planSk,
  runPk,
  runToItems,
  type StoredPlan,
  type StoredRun,
} from "./runItems";

export { ReceiptExistsError, type PlanCommit };

/** Keys of the seeded version record. */
export const VERSION_KEY = { PK: "SYSTEM", SK: "VERSION" } as const;

/** DynamoDB transactions accept at most 100 operations; one goes to the run counter. */
export const MAX_RUN_ITEMS = 99;

/** A stored record exists but does not match its schema. */
export class InvalidRecordError extends Error {
  constructor(what: string) {
    super(`Stored ${what} record does not match its schema`);
    this.name = "InvalidRecordError";
  }
}

/** The daily run limit is spent. */
export class RunLimitError extends Error {
  constructor() {
    super("Daily demo run limit reached");
    this.name = "RunLimitError";
  }
}

/** The run changed since the caller read it. Re-read and retry. */
export class ConflictError extends Error {
  constructor(runId: string) {
    super(`Run ${runId} was changed by another request`);
    this.name = "ConflictError";
  }
}

/** DynamoDB transactions accept at most 100 operations. */
export const MAX_TRANSACTION_OPS = 100;

/**
 * What a state change writes: META always (it carries the version check),
 * entities whose stored form changed, deletions, and new events.
 */
export function stateChanges(previous: StoredRun, next: StoredRun) {
  const before = new Map(
    entityItems(previous).map((i) => [i.SK, JSON.stringify(i)]),
  );
  const after = entityItems(next);
  const afterKeys = new Set(after.map((i) => i.SK));
  const puts = after.filter((i) => before.get(i.SK) !== JSON.stringify(i));
  const deletes = [...before.keys()].filter((sk) => !afterKeys.has(sk));
  const newEvents = next.events.filter((e) => e.seq > previous.meta.eventSeq);
  return { puts, deletes, events: eventItems(next, newEvents) };
}

/** Caps how many runs one UTC day may create. The counter lives in the same transaction as the run. */
export interface RunQuota {
  day: string; // YYYY-MM-DD
  max: number;
  /** Epoch seconds after which the counter itself may be deleted. */
  counterExpiresAt: number;
}

/** Storage boundary for the API. Route code depends on this, never on AWS. */
export interface RunRepo {
  readonly kind: StorageKind;
  /** Returns null when the record is missing; throws InvalidRecordError when it is malformed. */
  getVersion(): Promise<VersionRecord | null>;
  /** Writes the whole run atomically. Throws RunLimitError when the quota is spent. */
  createRun(run: StoredRun, quota: RunQuota): Promise<void>;
  /** Returns null when no such run is stored. */
  getRun(runId: string): Promise<StoredRun | null>;
  /**
   * Replaces `previous` with `next` atomically, only if the stored run is still
   * at previous.meta.stateVersion. Throws ConflictError otherwise.
   */
  saveRun(previous: StoredRun, next: StoredRun): Promise<void>;
  /**
   * Stores a proposal in its run's partition, only if the run is still at
   * proposal.stateVersion. Throws ConflictError otherwise. Never changes the
   * run itself, so it never bumps the state version.
   */
  savePlan(proposal: PlanProposal, runExpiresAt: number): Promise<void>;
  /** Returns null when no such proposal is stored (expired ones may still be). */
  getPlan(runId: string, planId: string): Promise<PlanProposal | null>;
  /** The proposal and whether one of its plans was approved; null when none is stored. */
  getStoredPlan(runId: string, planId: string): Promise<StoredPlan | null>;
  /**
   * Saves an approval atomically: the run's new state, the proposal marked
   * as approved and the receipt, only if the run is still at
   * previous.meta.stateVersion, the proposal was never approved and the
   * receipt's key was never used. Throws ReceiptExistsError when the key
   * was used, ConflictError for anything else that changed.
   */
  commitPlan(commit: PlanCommit): Promise<void>;
}

/** In-process storage for local development and tests. */
export class MemoryRunRepo implements RunRepo {
  readonly kind = "memory" as const;
  private version: unknown;
  private runs = new Map<string, StoredRun>();
  private counters = new Map<string, number>();
  private plans = new Map<string, StoredPlan>();

  constructor(version: unknown = null) {
    this.version = version;
  }

  async getVersion(): Promise<VersionRecord | null> {
    if (this.version === null) return null;
    const parsed = VersionRecordSchema.safeParse(this.version);
    if (!parsed.success) throw new InvalidRecordError("version");
    return parsed.data;
  }

  async createRun(run: StoredRun, quota: RunQuota): Promise<void> {
    const used = this.counters.get(quota.day) ?? 0;
    if (used >= quota.max) throw new RunLimitError();
    if (this.runs.has(run.meta.runId)) throw new Error("Run ID collision");
    this.counters.set(quota.day, used + 1);
    // Copies, so callers cannot mutate stored state by reference.
    this.runs.set(run.meta.runId, structuredClone(run));
  }

  async getRun(runId: string): Promise<StoredRun | null> {
    const run = this.runs.get(runId);
    return run ? structuredClone(run) : null;
  }

  async saveRun(previous: StoredRun, next: StoredRun): Promise<void> {
    const stored = this.runs.get(previous.meta.runId);
    if (!stored || stored.meta.stateVersion !== previous.meta.stateVersion) {
      throw new ConflictError(previous.meta.runId);
    }
    // Receipts are written only by commitPlan, as in DynamoDB.
    const saved = structuredClone(next);
    if (stored.receipts) saved.receipts = stored.receipts;
    else delete saved.receipts;
    this.runs.set(next.meta.runId, saved);
  }

  async savePlan(proposal: PlanProposal): Promise<void> {
    const run = this.runs.get(proposal.runId);
    if (!run || run.meta.stateVersion !== proposal.stateVersion) {
      throw new ConflictError(proposal.runId);
    }
    this.plans.set(`${proposal.runId}/${proposal.planId}`, {
      proposal: structuredClone(proposal),
      approval: null,
    });
  }

  async getPlan(runId: string, planId: string): Promise<PlanProposal | null> {
    return (await this.getStoredPlan(runId, planId))?.proposal ?? null;
  }

  async getStoredPlan(
    runId: string,
    planId: string,
  ): Promise<StoredPlan | null> {
    const plan = this.plans.get(`${runId}/${planId}`);
    return plan ? structuredClone(plan) : null;
  }

  /** All the checks first, then every write: nothing is half-applied. */
  async commitPlan(c: PlanCommit): Promise<void> {
    const runId = c.previous.meta.runId;
    const stored = this.runs.get(runId);
    if (stored?.receipts?.some((r) => r.receiptId === c.receipt.receiptId)) {
      throw new ReceiptExistsError(c.receipt.receiptId);
    }
    const plan = this.plans.get(`${runId}/${c.planId}`);
    if (
      !stored ||
      stored.meta.stateVersion !== c.previous.meta.stateVersion ||
      !plan ||
      plan.approval
    ) {
      throw new ConflictError(runId);
    }
    const saved = structuredClone(c.next);
    saved.receipts = [...(stored.receipts ?? []), structuredClone(c.receipt)];
    this.runs.set(runId, saved);
    plan.approval = structuredClone(c.mark);
  }
}

/** DynamoDB storage. The client is injected so Lambda can reuse one across invocations. */
export class DynamoRunRepo implements RunRepo {
  readonly kind = "dynamodb" as const;
  private client: DynamoDBDocumentClient;
  private tableName: string;

  constructor(client: DynamoDBDocumentClient, tableName: string) {
    this.client = client;
    this.tableName = tableName;
  }

  async getVersion(): Promise<VersionRecord | null> {
    const { Item } = await this.client.send(
      new GetCommand({
        TableName: this.tableName,
        Key: VERSION_KEY,
        ConsistentRead: true,
      }),
    );
    if (!Item) return null;
    const parsed = VersionRecordSchema.safeParse({
      version: Item.version,
      seededAt: Item.seededAt,
    });
    if (!parsed.success) throw new InvalidRecordError("version");
    return parsed.data;
  }

  async createRun(run: StoredRun, quota: RunQuota): Promise<void> {
    const items = runToItems(run);
    if (items.length > MAX_RUN_ITEMS) {
      throw new Error(
        `Run has ${items.length} items; one transaction holds ${MAX_RUN_ITEMS}`,
      );
    }
    try {
      await this.client.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              // Index 0: the quota. Fails the whole transaction once the day's limit is reached.
              Update: {
                TableName: this.tableName,
                Key: { PK: "SYSTEM", SK: `RUNS#${quota.day}` },
                UpdateExpression: "ADD #count :one SET #exp = :exp",
                ConditionExpression:
                  "attribute_not_exists(#count) OR #count < :max",
                ExpressionAttributeNames: {
                  "#count": "count",
                  "#exp": "expiresAt",
                },
                ExpressionAttributeValues: {
                  ":one": 1,
                  ":max": quota.max,
                  ":exp": quota.counterExpiresAt,
                },
              },
            },
            ...items.map((Item) => ({
              Put: {
                TableName: this.tableName,
                Item,
                ConditionExpression: "attribute_not_exists(PK)",
              },
            })),
          ],
        }),
      );
    } catch (error) {
      const reasons = (error as { CancellationReasons?: { Code?: string }[] })
        .CancellationReasons;
      if (reasons?.[0]?.Code === "ConditionalCheckFailed")
        throw new RunLimitError();
      throw error;
    }
  }

  async getRun(runId: string): Promise<StoredRun | null> {
    const items: Record<string, unknown>[] = [];
    let ExclusiveStartKey: Record<string, unknown> | undefined;
    do {
      const page = await this.client.send(
        new QueryCommand({
          TableName: this.tableName,
          KeyConditionExpression: "PK = :pk",
          // Proposals live in the partition too, but are read only by planId.
          FilterExpression: "NOT begins_with(SK, :plan)",
          ExpressionAttributeValues: { ":pk": runPk(runId), ":plan": "PLAN#" },
          ConsistentRead: true,
          ExclusiveStartKey,
        }),
      );
      items.push(...(page.Items ?? []));
      ExclusiveStartKey = page.LastEvaluatedKey;
    } while (ExclusiveStartKey);
    return itemsToRun(runId, items);
  }

  async saveRun(previous: StoredRun, next: StoredRun): Promise<void> {
    const { puts, deletes, events } = stateChanges(previous, next);
    const ops = 1 + puts.length + deletes.length + events.length;
    if (ops > MAX_TRANSACTION_OPS) {
      throw new Error(
        `State change needs ${ops} writes; one transaction holds ${MAX_TRANSACTION_OPS}`,
      );
    }
    const PK = runPk(next.meta.runId);
    try {
      await this.client.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              // Index 0: optimistic lock. Fails the whole change if anyone else wrote first.
              Put: {
                TableName: this.tableName,
                Item: metaItem(next),
                ConditionExpression: "#meta.#version = :expected",
                ExpressionAttributeNames: {
                  "#meta": "meta",
                  "#version": "stateVersion",
                },
                ExpressionAttributeValues: {
                  ":expected": previous.meta.stateVersion,
                },
              },
            },
            ...puts.map((Item) => ({
              Put: { TableName: this.tableName, Item },
            })),
            ...deletes.map((SK) => ({
              Delete: { TableName: this.tableName, Key: { PK, SK } },
            })),
            ...events.map((Item) => ({
              Put: {
                TableName: this.tableName,
                Item,
                ConditionExpression: "attribute_not_exists(PK)",
              },
            })),
          ],
        }),
      );
    } catch (error) {
      const reasons = (error as { CancellationReasons?: { Code?: string }[] })
        .CancellationReasons;
      if (reasons?.some((r) => r.Code === "ConditionalCheckFailed")) {
        throw new ConflictError(next.meta.runId);
      }
      throw error;
    }
  }

  async savePlan(proposal: PlanProposal, runExpiresAt: number): Promise<void> {
    try {
      await this.client.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              // Index 0: the run must still be at the version the plans came from.
              ConditionCheck: {
                TableName: this.tableName,
                Key: { PK: runPk(proposal.runId), SK: "META" },
                ConditionExpression: "#meta.#version = :expected",
                ExpressionAttributeNames: {
                  "#meta": "meta",
                  "#version": "stateVersion",
                },
                ExpressionAttributeValues: {
                  ":expected": proposal.stateVersion,
                },
              },
            },
            {
              Put: {
                TableName: this.tableName,
                Item: planItem(proposal, runExpiresAt),
                ConditionExpression: "attribute_not_exists(PK)",
              },
            },
          ],
        }),
      );
    } catch (error) {
      const reasons = (error as { CancellationReasons?: { Code?: string }[] })
        .CancellationReasons;
      if (reasons?.some((r) => r.Code === "ConditionalCheckFailed")) {
        throw new ConflictError(proposal.runId);
      }
      throw error;
    }
  }

  async getPlan(runId: string, planId: string): Promise<PlanProposal | null> {
    return (await this.getStoredPlan(runId, planId))?.proposal ?? null;
  }

  async getStoredPlan(
    runId: string,
    planId: string,
  ): Promise<StoredPlan | null> {
    const { Item } = await this.client.send(
      new GetCommand({
        TableName: this.tableName,
        Key: { PK: runPk(runId), SK: planSk(planId) },
        ConsistentRead: true,
      }),
    );
    return Item ? itemToStoredPlan(runId, Item) : null;
  }

  async commitPlan(c: PlanCommit): Promise<void> {
    await commitPlanDynamo(
      this.client,
      this.tableName,
      c,
      (runId) => new ConflictError(runId),
    );
  }
}
