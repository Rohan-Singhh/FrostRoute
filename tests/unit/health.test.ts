import { describe, it, expect } from "vitest";
import { HealthSchema } from "../../packages/contracts/src/index";
import { handler } from "../../apps/api/src/handler";

describe("health contract", () => {
  it("returns a valid JSON response from the Lambda handler", async () => {
    const result = await handler();
    expect(result.statusCode).toBe(200);
    expect(result.headers?.["content-type"]).toBe("application/json");
    expect(HealthSchema.parse(JSON.parse(result.body!))).toEqual({
      service: "frostroute",
      status: "ok",
    });
  });
  it.each([
    {},
    { status: "ok", service: "other" },
    { status: "down", service: "frostroute" },
  ])("rejects invalid responses %o", (payload) => {
    expect(HealthSchema.safeParse(payload).success).toBe(false);
  });
});
