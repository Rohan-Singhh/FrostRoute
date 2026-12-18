import { describe, expect, it } from "vitest";
import { clockAt, pct, rupees } from "../../apps/web/src/format";
import { duration, lineText, money, rateValue } from "../../apps/web/src/costs";

describe("clockAt", () => {
  it("adds simulation minutes to the fixture clock start", () => {
    expect(clockAt(0, "05:00 IST")).toBe("05:00 IST");
    expect(clockAt(540, "05:00 IST")).toBe("14:00 IST");
    expect(clockAt(125, "05:00 IST")).toBe("07:05 IST");
  });

  it("marks times past midnight with a day offset", () => {
    expect(clockAt(1200, "05:00 IST")).toBe("01:00 IST (+1d)");
  });

  it("falls back to elapsed time when the label has no clock", () => {
    expect(clockAt(90, "dawn")).toBe("T+01:30");
  });
});

describe("money and ratios", () => {
  it("formats paise as rupees", () => {
    expect(rupees(50000)).toBe("₹500");
  });
  it("guards against a zero denominator", () => {
    expect(pct(1, 0)).toBe("–");
    expect(pct(600, 1000)).toBe("60%");
  });
});

describe("cost text", () => {
  it("shows whole rupees plainly, paise to two places and avoided costs with a minus", () => {
    expect(money(310_000)).toBe("₹3,100");
    expect(money(91_667)).toBe("₹916.67");
    expect(money(22_160)).toBe("₹221.60");
    expect(money(-132_929)).toBe("−₹1,329.29");
  });

  it("states a rate per unit, with the published figure when it is quoted for a block", () => {
    expect(rateValue(845, 1, "km")).toBe("₹8.45 per km");
    expect(rateValue(215_000, 302, "km")).toBe(
      "about ₹7.12 per km (₹2,150 per 302 km)",
    );
    expect(rateValue(null, 1, "unit")).toBe("unknown");
  });

  it("writes a cost line as quantity at rate equals amount", () => {
    const line = {
      kind: "distance" as const,
      label: "Extra distance, Truck 1",
      rateKey: "distance",
      quantity: 120_000,
      unit: "m" as const,
      ratePaise: 1200,
      ratePer: 1,
      amountPaise: 144_000,
    };
    expect(lineText(line)).toBe(
      "Extra distance, Truck 1: 120 km at ₹12 per km = ₹1,440",
    );
    expect(
      lineText({
        ...line,
        kind: "late-penalty",
        label: "Late delivery penalty, Customer C",
        quantity: 120,
        unit: "min",
        ratePaise: 50_000,
        amountPaise: 100_000,
      }),
    ).toBe(
      "Late delivery penalty, Customer C: 2 h at ₹500 per hour late = ₹1,000",
    );
    expect(
      lineText({
        ...line,
        kind: "handling",
        unit: "unit",
        quantity: 100,
        ratePaise: null,
        amountPaise: null,
        label: "Handling",
      }),
    ).toBe("Handling: 100 cartons at an unknown rate = unknown");
    expect(duration(164)).toBe("2 h 44 min");
  });
});
