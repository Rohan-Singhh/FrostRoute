import { describe, expect, it } from "vitest";
import { clockAt, pct, rupees } from "../../apps/web/src/format";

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
