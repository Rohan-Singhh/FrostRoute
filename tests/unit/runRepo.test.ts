import { describe, it, expect, vi, afterEach } from "vitest";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand } from "@aws-sdk/lib-dynamodb";
import {
  DynamoRunRepo,
  InvalidRecordError,
  VERSION_KEY,
} from "../../apps/api/src/storage/runRepo";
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
