import {
  GetCommand,
  QueryCommand,
  TransactWriteCommand,
  type DynamoDBDocumentClient,
} from "@aws-sdk/lib-dynamodb";
import {
  VersionRecordSchema,
  type StorageKind,
  type VersionRecord,
} from "../../../../packages/contracts/src/index";
import { itemsToRun, runPk, runToItems, type StoredRun } from "./runItems";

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
}

/** In-process storage for local development and tests. */
export class MemoryRunRepo implements RunRepo {
  readonly kind = "memory" as const;
  private version: unknown;
  private runs = new Map<string, StoredRun>();
  private counters = new Map<string, number>();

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
          ExpressionAttributeValues: { ":pk": runPk(runId) },
          ConsistentRead: true,
          ExclusiveStartKey,
        }),
      );
      items.push(...(page.Items ?? []));
      ExclusiveStartKey = page.LastEvaluatedKey;
    } while (ExclusiveStartKey);
    return itemsToRun(runId, items);
  }
}
