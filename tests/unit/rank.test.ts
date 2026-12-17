import { describe, expect, it } from "vitest";
import type { RecoveryOption } from "../../packages/contracts/src/index";
import {
  baselineSavings,
  compareOptions,
  dispatchReview,
} from "../../packages/engine/src/index";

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

  it("ranks a plan that leaves a priority order undelivered today below one that delivers it, whatever the cost", () => {
    const undelivered = option("cheap-undelivered", {
      totalPaise: 1_000,
      arrivals: [
        {
          orderId: "ORD-1",
          plannedEta: 500,
          eta: 1_500,
          minutesLate: 1_000,
          plannedMinutesLate: 0,
        },
      ],
    });
    const delivered = option("dear-delivered", { totalPaise: 90_000 });
    expect(
      compareOptions("ORD-1", 0, [undelivered, delivered], 0, [], ["ORD-1"])
        .recommendedId,
    ).toBe("dear-delivered");
    // A standard order is not counted: cost decides.
    expect(
      compareOptions("ORD-1", 0, [undelivered, delivered]).recommendedId,
    ).toBe("cheap-undelivered");
  });

  it("at equal cost prefers less total lateness across every order a plan touches, then the ID", () => {
    const late = (id: string, minutes: number[]) =>
      option(id, {
        arrivals: minutes.map((m, i) => ({
          orderId: `ORD-${i + 1}`,
          plannedEta: 500,
          eta: 500 + m,
          minutesLate: m,
          plannedMinutesLate: 0,
        })),
      });
    const c = compareOptions("ORD-1", 0, [
      late("b", [30, 30]),
      late("a", [40, 0]),
      late("c", [40, 0]),
    ]);
    expect(c.options.map((o) => o.id)).toEqual(["a", "c", "b"]);
  });

  it("measures savings against waiting, definitive only when no cost is unknown", () => {
    const c = compareOptions("ORD-1", 0, [
      option("wait:X", { strategy: "wait", totalPaise: 300_000 }),
      option("known", { totalPaise: 100_000 }),
      option("partial", { totalPaise: 50_000, partial: true }),
      option("ruled-out", { feasible: false }),
    ]);
    expect(baselineSavings(c)).toEqual([
      { optionId: "partial", paise: 250_000, definitive: false },
      { optionId: "known", paise: 200_000, definitive: true },
    ]);
    // No possible waiting plan, no baseline.
    expect(
      baselineSavings(
        compareOptions("ORD-1", 0, [
          option("wait:X", { strategy: "wait", feasible: false }),
          option("known"),
        ]),
      ),
    ).toEqual([]);
  });

  it("asks for dispatch review, with each distinct constraint, only when every plan fails", () => {
    const closed = { code: "road-closed" as const, message: "Road shut." };
    const c = compareOptions(
      "ORD-1",
      0,
      [
        option("a", { feasible: false, rejections: [closed] }),
        option("b", { feasible: false, rejections: [closed] }),
      ],
      0,
      [{ strategy: "pickup", reason: "No truck passes the hub." }],
    );
    expect(dispatchReview(c, "the hospital order")).toEqual({
      message:
        "None of the 2 plans evaluated can deliver the hospital order today. A dispatcher should review it: call the customer, agree a new deadline or arrange transport outside this network.",
      constraints: ["Road shut.", "No truck passes the hub."],
    });
    expect(dispatchReview(compareOptions("ORD-1", 0, [option("x")]))).toBe(
      null,
    );
  });
});
