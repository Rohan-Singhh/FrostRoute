import type {
  APIGatewayProxyEventV2,
  APIGatewayProxyStructuredResultV2,
  Context,
} from "aws-lambda";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { createApi, type Api } from "./app";
import { DynamoRunRepo } from "./storage/runRepo";

// Created once per Lambda container and reused across invocations.
let api: Api | undefined;

function getApi(): Api {
  if (!api) {
    const tableName = process.env.TABLE_NAME;
    if (!tableName) throw new Error("TABLE_NAME is not set");
    const client = DynamoDBDocumentClient.from(new DynamoDBClient({}));
    api = createApi({
      repo: new DynamoRunRepo(client, tableName),
      // Stamped by scripts/deploy.ts from git, so /health reports the code actually running.
      build: process.env.CODE_VERSION || "unknown",
    });
  }
  return api;
}

export async function handler(
  event: APIGatewayProxyEventV2,
  context: Pick<Context, "awsRequestId">,
): Promise<APIGatewayProxyStructuredResultV2> {
  // The Lambda request ID appears on every log line, so the browser can quote it.
  const requestId = context.awsRequestId;
  try {
    const body =
      event.body && event.isBase64Encoded
        ? Buffer.from(event.body, "base64").toString("utf8")
        : event.body;
    return await getApi().handle({
      method: event.requestContext.http.method,
      path: event.rawPath,
      requestId,
      // HTTP API payload v2 already lower-cases header names.
      headers: event.headers ?? {},
      body,
    });
  } catch (err) {
    console.error({
      msg: "handler setup failed",
      requestId,
      error: err instanceof Error ? err.message : String(err),
    });
    return {
      statusCode: 500,
      headers: {
        "content-type": "application/json",
        "cache-control": "no-store",
        "x-request-id": requestId,
      },
      body: JSON.stringify({
        error: { code: "internal", message: "Unexpected error" },
        requestId,
      }),
    };
  }
}
