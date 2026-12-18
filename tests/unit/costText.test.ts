import { describe, expect, it } from "vitest";
import type {
  CostLine,
  Rate,
  RecoveryOption,
} from "../../packages/contracts/src/index";
import {
  RECOVERY_CONTEXT,
  extraCostWords,
  rateInputs,
  toRupees,
  versusWaiting,
  waitingNote,
  wholeRupees,
} from "../../apps/web/src/costs";

/** The card's figures: whole rupees, and each plan against waiting. */

const ORDER = "ORD-1";

function option(
  id: string,
  totalPaise: number,
  minutesLate: number,
  costs: CostLine[] = [],
): RecoveryOption {
  return {
    id,
    strategy: id === "wait" ? "wait" : "substitute",
    title: id,
    orderIds: [ORDER],
    changes: { reroutes: [], newShipments: [], stockMoves: [] },
    arrivals: [
      {
        orderId: ORDER,
        plannedEta: 600,
        eta: 600 + minutesLate,
        minutesLate,
        plannedMinutesLate: 0,
      },
    ],
    waitingMinutes: 0,
    costs,
    totalPaise,
    partial: false,
    feasible: true,
    rejections: [],
    warnings: [],
    approvals: [],
  };
}

const penaltyLine = (amountPaise: number): CostLine => ({
  kind: "late-penalty",
  label: "Late delivery penalty",
  rateKey: `late-penalty:${ORDER}`,
  quantity: 63,
  unit: "min",
  ratePaise: 50_000,
  ratePer: 1,
  amountPaise,
});

// ₹500 an hour, pro rata per minute.
const penaltyFor = (late: number) => Math.round((late * 50_000) / 60);

describe("whole rupees", () => {
  it("rounds paise to the nearest rupee, halves away from zero", () => {
    expect(toRupees(2_227_852)).toBe(22_279);
    expect(toRupees(68_314)).toBe(683);
    expect(toRupees(150)).toBe(2);
    expect(toRupees(-150)).toBe(-2);
    expect(toRupees(0)).toBe(0);
  });

  it("formats with Indian grouping and no paise", () => {
    expect(wholeRupees(2_227_852)).toBe("₹22,279");
    expect(wholeRupees(1_234_567_89)).toBe("₹12,34,568");
    expect(wholeRupees(-68_314)).toBe("−₹683");
    expect(wholeRupees(0)).toBe("₹0");
    expect(wholeRupees(40)).toBe("₹0");
  });
});

describe("a plan against waiting", () => {
  const wait = option("wait", 68_314, 63, [penaltyLine(52_500)]);

  it("says how much more it costs and the lateness and penalty it avoids", () => {
    const sub = option("sub", 2_227_852, 0);
    // ₹22,279 − ₹683, the figures on the two cards.
    expect(versusWaiting(sub, wait, ORDER, penaltyFor)).toBe(
      "vs waiting: ₹21,596 more, avoids 1 h 3 min late (₹525 penalty)",
    );
  });

  it("says when a plan is later than waiting, or only less late", () => {
    expect(
      versusWaiting(option("detour", 160_978, 292), wait, ORDER, penaltyFor),
    ).toBe("vs waiting: ₹927 more, 3 h 49 min later");
    expect(
      versusWaiting(option("x", 50_000, 20), wait, ORDER, penaltyFor),
    ).toBe("vs waiting: ₹183 less, 43 min less late (₹358 less penalty)");
  });

  it("says when only known costs are compared", () => {
    const partial = { ...option("p", 100_000, 0), partial: true };
    expect(versusWaiting(partial, wait, ORDER, penaltyFor)).toBe(
      "vs waiting: ₹317 more in known costs, avoids 1 h 3 min late (₹525 penalty)",
    );
  });

  it("has nothing to say for waiting itself, or when waiting is not possible", () => {
    expect(versusWaiting(wait, wait, ORDER, penaltyFor)).toBeNull();
    expect(
      versusWaiting(option("sub", 1, 0), null, ORDER, penaltyFor),
    ).toBeNull();
  });
});

describe("the waiting plan's own cost", () => {
  it("never reads ₹0 as free: it names the late penalty", () => {
    // Late as dispatched already: waiting adds nothing, the penalty stays.
    expect(waitingNote(option("wait", 0, 66), ORDER, penaltyFor)).toBe(
      "No extra spend; its cost is the late penalty: ₹550",
    );
    expect(
      waitingNote(
        option("wait", 52_500, 63, [penaltyLine(52_500)]),
        ORDER,
        penaltyFor,
      ),
    ).toBe("No extra spend; its cost is the late penalty: ₹525");
  });

  it("separates new spending from the penalty", () => {
    expect(
      waitingNote(
        option("wait", 68_314, 63, [penaltyLine(52_500)]),
        ORDER,
        penaltyFor,
      ),
    ).toBe("₹158 of new spending, plus the late penalty: ₹525");
  });

  it("says no extra spend when waiting is on time and free", () => {
    expect(waitingNote(option("wait", 0, 0), ORDER, penaltyFor)).toBe(
      "No extra spend",
    );
  });
});

describe("the inputs behind a rate", () => {
  const card = RECOVERY_CONTEXT.rates;

  it("marks the diesel price published and the truck's efficiency assumed", () => {
    const inputs = rateInputs("distance", card.distance);
    expect(inputs.map((i) => [i.text, i.basis])).toEqual([
      ["Diesel at ₹95.36 a litre", "sourced"],
      ["The truck runs 5 km on a litre", "assumption"],
    ]);
    // The price and its second source; the mileage page backs the efficiency.
    expect(inputs[0]!.source?.title).toMatch(/Diesel price/);
    expect(inputs[0]!.more).toBe(1);
    expect(inputs[1]!.source?.title).toMatch(/mileage/);
    expect(inputs[1]!.more).toBe(0);
  });

  it("marks the wage published and the hours worked a month assumed", () => {
    expect(
      rateInputs("driving", card.driving!).map((i) => [i.text, i.basis]),
    ).toEqual([
      ["Driver pay of ₹16,868 a month", "sourced"],
      ["208 working hours a month", "assumption"],
    ]);
  });

  it("keeps a simple rate as one input with its own basis", () => {
    expect(rateInputs("handling", card.handling)).toEqual([
      {
        text: "₹8 per carton",
        basis: "assumption",
        source: card.handling.sources[0],
        more: card.handling.sources.length - 1,
      },
    ]);
  });

  it("does not split a rate it has no wording for", () => {
    const toll: Rate = {
      ...card.distance,
      label: "Toll",
      paise: 215_000,
      per: 302,
    };
    expect(rateInputs("toll:x", toll).map((i) => i.text)).toEqual([
      "about ₹7.12 per km (₹2,150 per 302 km)",
    ]);
  });
});

describe("extraCostWords", () => {
  it("names a cost, a saving or nothing, in whole rupees", () => {
    expect(extraCostWords(2_253_970)).toBe("extra cost ₹22,540");
    expect(extraCostWords(-67_919)).toBe("₹679 less than the original plan");
    expect(extraCostWords(0)).toBe("no extra cost");
    expect(extraCostWords(40)).toBe("no extra cost");
  });
});
