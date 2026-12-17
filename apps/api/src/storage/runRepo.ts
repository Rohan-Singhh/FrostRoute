import { GetCommand, type DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import {
  VersionRecordSchema,
  type StorageKind,
  type VersionRecord,
} from "../../../../packages/contracts/src/index";

/** Keys of the seeded version record. Run data will use PK=RUN#id from CP03. */
export const VERSION_KEY = { PK: "SYSTEM", SK: "VERSION" } as const;

/** A stored record exists but does not match its schema. */
export class InvalidRecordError extends Error {
  constructor(what: string) {
    super(`Stored ${what} record does not match its schema`);
    this.name = "InvalidRecordError";
  }
}

/** Storage boundary for the API. Route code depends on this, never on AWS. */
export interface RunRepo {
  readonly kind: StorageKind;
  /** Returns null when the record is missing; throws InvalidRecordError when it is malformed. */
  getVersion(): Promise<VersionRecord | null>;
}

/** In-process storage for local development and tests. */
export class MemoryRunRepo implements RunRepo {
  readonly kind = "memory" as const;
  private version: unknown;

  constructor(version: unknown = null) {
    this.version = version;
  }

  async getVersion(): Promise<VersionRecord | null> {
    if (this.version === null) return null;
    const parsed = VersionRecordSchema.safeParse(this.version);
    if (!parsed.success) throw new InvalidRecordError("version");
    return parsed.data;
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
}
