import type { APIGatewayProxyStructuredResultV2 } from "aws-lambda";
import { HealthSchema } from "../../../packages/contracts/src/index";

export async function handler(): Promise<APIGatewayProxyStructuredResultV2> {
  const health = HealthSchema.parse({ service: "frostroute", status: "ok" });
  return {
    statusCode: 200,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
    },
    body: JSON.stringify(health),
  };
}
