import { describe, expect, it } from "vitest";
import type { RecoveryOption } from "../../packages/contracts/src/index";
import { compareOptions } from "../../packages/engine/src/index";

/** A minimal option: only the fields ranking reads matter here. */
const option = (
  id: string,
  over: Partial<RecoveryOption> = {},
): RecoveryOption => ({
  id,
  strategy: "detour",
  title: id,
  orderIds: ["ORD-1"],
  changes: { reroutes: [], newShipments: [], stockMoves: [] },
  arrivals: [
    {
      orderId: "ORD-1",
      plannedEta: 500,
      eta: 500,
      minutesLate: 0,
      plannedMinutesLate: 0,
    },
  ],
  waitingMinutes: 0,
  costs: [],
  totalPaise: 10_000,
  partial: false,
  feasible: true,
  rejections: [],
  warnings: [],
  approvals: [],
  ...over,
});

const approval = {
  code: "soft-deadline" as const,
  orderId: "ORD-3",
  minutesLate: 10,
  addedMinutes: 10,
  penaltyPaise: 5_000,
  message: "Needs approval.",
};

describe("ranking options", () => {
  it("puts possible options first, cheapest first", () => {
    const c = compareOptions("ORD-1", 0, [
      option("dear", { totalPaise: 20_000 }),
      option("ruled-out", { totalPaise: 1, feasible: false }),
      option("cheap", { totalPaise: 5_000 }),
    ]);
    expect(c.options.map((o) => o.id)).toEqual(["cheap", "dear", "ruled-out"]);
    expect(c.recommendedId).toBe("cheap");
    expect(c.savings).toEqual([
      { optionId: "dear", paise: 15_000, partial: false },
    ]);
  });

  it("at equal cost and lateness, prefers the option that needs no approval", () => {
    const c = compareOptions("ORD-1", 0, [
      option("a-needs-approval", { approvals: [approval] }),
      option("b-plain"),
    ]);
    expect(c.recommendedId).toBe("b-plain");
  });

  it("still recommends a cheaper option that needs approval; its penalty is in its cost", () => {
    const c = compareOptions("ORD-1", 0, [
      option("needs-approval", { totalPaise: 9_000, approvals: [approval] }),
      option("plain"),
    ]);
    expect(c.recommendedId).toBe("needs-approval");
  });

  it("carries the kinds of plan that do not apply, with their reasons", () => {
    const notOffered = [
      { strategy: "pickup" as const, reason: "No truck passes the hub." },
    ];
    expect(
      compareOptions("ORD-1", 0, [option("x")], 0, notOffered).notOffered,
    ).toEqual(notOffered);
    expect(compareOptions("ORD-1", 0, [option("x")]).notOffered).toEqual([]);
  });
});
