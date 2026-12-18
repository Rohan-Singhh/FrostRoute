import { afterEach, describe, expect, it, vi } from "vitest";
import {
  forecastDateLabel,
  forecastDay,
  forecastTitle,
  readAtLabel,
  thresholdsLine,
} from "../../apps/web/src/forecast";

describe("the forecast's title and labels", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("says this morning before 11:00 IST", () => {
    vi.useFakeTimers();
    // 09:00 IST on 18 December.
    vi.setSystemTime(new Date("2026-12-18T03:30:00Z"));
    const now = new Date();
    expect(forecastDay(now)).toBe("2026-12-18");
    expect(forecastTitle(now)).toBe("This morning's forecast");
    expect(forecastDateLabel(forecastDay(now))).toBe("Friday 18 December");
  });

  it("says tomorrow morning from 11:00 IST", () => {
    vi.useFakeTimers();
    // 15:00 IST on 18 December.
    vi.setSystemTime(new Date("2026-12-18T09:30:00Z"));
    const now = new Date();
    expect(forecastDay(now)).toBe("2026-12-19");
    expect(forecastTitle(now)).toBe("Tomorrow morning's forecast");
    expect(forecastDateLabel(forecastDay(now))).toBe("Saturday 19 December");
  });

  it("changes exactly at 11:00 IST, and late at night stays on tomorrow", () => {
    expect(forecastTitle(new Date("2026-12-18T05:29:59Z"))).toBe(
      "This morning's forecast",
    );
    expect(forecastTitle(new Date("2026-12-18T05:30:00Z"))).toBe(
      "Tomorrow morning's forecast",
    );
    // 23:30 IST on the 18th: the 19th's morning is still tomorrow.
    expect(forecastTitle(new Date("2026-12-18T18:00:00Z"))).toBe(
      "Tomorrow morning's forecast",
    );
    // 00:30 IST on the 19th: the 19th's morning is now this morning.
    expect(forecastTitle(new Date("2026-12-18T19:00:00Z"))).toBe(
      "This morning's forecast",
    );
  });

  it("titles a loaded forecast by the day it covers", () => {
    const readAt = new Date("2026-12-18T03:30:00Z");
    expect(forecastTitle(readAt, "2026-12-18")).toBe("This morning's forecast");
    expect(forecastTitle(readAt, "2026-12-19")).toBe(
      "Tomorrow morning's forecast",
    );
  });

  it("gives the read time in IST and the thresholds the forecast uses", () => {
    expect(readAtLabel("2026-12-18T03:30:00.000Z")).toBe("09:00 IST");
    expect(readAtLabel("2026-12-18T18:45:00.000Z")).toBe("00:15 IST");
    expect(thresholdsLine()).toBe(
      "Under 200 m: road closed · under 500 m: thick fog · under 1 km: light fog",
    );
  });
});
