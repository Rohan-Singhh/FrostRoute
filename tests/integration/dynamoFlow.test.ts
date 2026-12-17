import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, QueryCommand } from "@aws-sdk/lib-dynamodb";
import {
  ApprovalRefusalSchema,
  ApprovalResultSchema,
  CreatedRunSchema,
  PlanProposalSchema,
  RunViewSchema,
} from "../../packages/contracts/src/index";
import { createApi } from "../../apps/api/src/app";
import { DynamoRunRepo } from "../../apps/api/src/storage/runRepo";
import { DynamoRuleError, fakeDynamo } from "../support/fakeDynamo";

/**
 * The deployed smoke test's flow, run through the DynamoDB repository
 * against an in-memory DynamoDB that enforces the service's request rules.
 * A plain mocked client accepted a query filtering on a key attribute,
 * which the real service refuses; this test would have caught it.
 */

const silent = { info: () => {}, error: () => {} };

function setup() {
  const client = DynamoDBDocumentClient.from(
    new DynamoDBClient({ region: "ap-southeast-2" }),
  );
  const db = fakeDynamo(client);
  let now = new Date("2026-12-18T00:30:00.000Z");
  const api = createApi({
    repo: new DynamoRunRepo(client, "frostroute-test"),
    logger: silent,
    now: () => now,
  });
  let n = 0;
  const call = async (
    method: string,
    path: string,
    body?: unknown,
    token?: string,
  ) => {
    const res = await api.handle({
      method,
      path,
      requestId: `req-${++n}`,
      headers: token ? { "x-run-token": token } : {},
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.statusCode, body: JSON.parse(res.body) as unknown };
  };
  return {
    db,
    call,
    wait: (seconds: number) => (now = new Date(now.getTime() + seconds * 1000)),
  };
}

describe("the smoke test's flow on DynamoDB's rules", () => {
  it("creates, reads, plays, adds fog, compares and approves once", async () => {
    const t = setup();
    const created = await t.call("POST", "/runs", {
      fixture: "winter-corridor",
    });
    expect(created.status).toBe(201);
    const { token, run } = CreatedRunSchema.parse(created.body);
    const path = `/runs/${run.runId}`;
    const v1 = run.stateVersion;

    const read = await t.call("GET", path, undefined, token);
    expect(read.status).toBe(200);
    expect((await t.call("GET", path, undefined, "wrong")).status).toBe(403);

    const play = await t.call(
      "POST",
      `${path}/clock`,
      { action: "play", expectedVersion: v1 },
      token,
    );
    expect(play.status).toBe(200);
    t.wait(3);
    const pause = await t.call(
      "POST",
      `${path}/clock`,
      { action: "pause", expectedVersion: v1 + 1 },
      token,
    );
    expect(pause.status).toBe(200);
    const stale = await t.call(
      "POST",
      `${path}/clock`,
      { action: "play", expectedVersion: v1 },
      token,
    );
    expect(stale.status).toBe(409);

    const fog = {
      eventId: randomUUID(),
      kind: "fog",
      zoneId: "FOG-YEW",
      startMinute: 0,
      endMinute: 240,
      effect: { type: "slowdown", speedPercent: 40 },
      expectedVersion: v1 + 2,
    };
    expect((await t.call("POST", `${path}/events`, fog, token)).status).toBe(
      200,
    );
    const retried = await t.call("POST", `${path}/events`, fog, token);
    expect(retried.status).toBe(200);
    expect(RunViewSchema.parse(retried.body).stateVersion).toBe(v1 + 3);

    const planned = await t.call(
      "POST",
      `${path}/plans`,
      { expectedVersion: v1 + 3 },
      token,
    );
    expect(planned.status).toBe(201);
    PlanProposalSchema.parse(planned.body);
    const after = RunViewSchema.parse(
      (await t.call("GET", path, undefined, token)).body,
    );
    expect(after.stateVersion).toBe(v1 + 3);

    const closed = await t.call(
      "POST",
      `${path}/events`,
      {
        eventId: randomUUID(),
        kind: "fog",
        zoneId: "FOG-AGE",
        startMinute: 0,
        endMinute: 400,
        effect: { type: "closure" },
        expectedVersion: v1 + 3,
      },
      token,
    );
    expect(closed.status).toBe(200);
    const atRisk = PlanProposalSchema.parse(
      (
        await t.call(
          "POST",
          `${path}/plans`,
          { expectedVersion: v1 + 4 },
          token,
        )
      ).body,
    );
    const best = atRisk.orders[0]!.comparison.recommendedId!;
    expect(best).toBeTruthy();

    // Two approvals of the same proposal at once: exactly one is saved.
    const bodies = [randomUUID(), randomUUID()].map((idempotencyKey) => ({
      idempotencyKey,
      optionId: best,
      expectedVersion: v1 + 4,
    }));
    const race = await Promise.all(
      bodies.map((b) =>
        t.call("POST", `${path}/plans/${atRisk.planId}/approve`, b, token),
      ),
    );
    expect(race.map((r) => r.status).sort()).toEqual([200, 409]);
    const winner = race.findIndex((r) => r.status === 200);
    ApprovalRefusalSchema.parse(race[1 - winner]!.body);
    const won = ApprovalResultSchema.parse(race[winner]!.body);

    // An identical retry returns the original receipt.
    const retry = await t.call(
      "POST",
      `${path}/plans/${atRisk.planId}/approve`,
      bodies[winner],
      token,
    );
    expect(retry.status).toBe(200);
    const again = ApprovalResultSchema.parse(retry.body);
    expect(again.replayed).toBe(true);
    expect(again.receipt).toEqual(won.receipt);

    const saved = RunViewSchema.parse(
      (await t.call("GET", path, undefined, token)).body,
    );
    expect(saved.stateVersion).toBe(v1 + 5);
    expect(saved.receipts).toHaveLength(1);
    expect(saved.inventory[0]!.total).toBe(810);

    // Proposals sit in their own partition, so reading a run never reads them.
    const runQueries = t.db.requests.filter((r) => r instanceof QueryCommand);
    expect(runQueries.length).toBeGreaterThan(0);
    for (const q of runQueries) {
      expect((q as QueryCommand).input.FilterExpression).toBeUndefined();
    }
  });

  it("refuses a query that filters on a key attribute, as DynamoDB does", async () => {
    const client = DynamoDBDocumentClient.from(
      new DynamoDBClient({ region: "ap-southeast-2" }),
    );
    fakeDynamo(client);
    await expect(
      client.send(
        new QueryCommand({
          TableName: "t",
          KeyConditionExpression: "PK = :pk",
          FilterExpression: "NOT begins_with(SK, :plan)",
          ExpressionAttributeValues: { ":pk": "RUN#x", ":plan": "PLAN#" },
        }),
      ),
    ).rejects.toBeInstanceOf(DynamoRuleError);
  });
});
