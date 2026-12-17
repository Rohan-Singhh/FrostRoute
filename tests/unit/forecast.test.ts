import { describe, expect, it } from "vitest";
import {
  beltCentre,
  fetchForecast,
  forecastDay,
  fogFor,
  morningVisibility,
  pickFor,
} from "../../apps/web/src/forecast";
import { loadFixture } from "../../apps/api/src/fixtures";

const zones = loadFixture("winter-corridor")!.snapshot.fogZones;

describe("the fog forecast", () => {
  it("reads visibility as fog by the thresholds on the page", () => {
    expect(fogFor(150)).toBe("closed");
    expect(fogFor(350)).toBe("thick");
    expect(fogFor(800)).toBe("light");
    expect(fogFor(5000)).toBeNull();
  });

  it("turns a foggy morning into the worst fog for its run of hours", () => {
    // 05:00 to 08:00 foggy, worst 120 m; clear from 09:00.
    expect(pickFor([400, 120, 300, 700, 12_000, 20_000])).toEqual({
      how: "closed",
      hours: 4,
    });
    expect(pickFor([900, 15_000])).toEqual({ how: "light", hours: 2 });
    expect(pickFor([24_000, 100])).toBeNull();
    expect(pickFor(new Array(10).fill(50))).toEqual({
      how: "closed",
      hours: 6,
    });
  });

  it("forecasts this morning before 11:00 IST, and tomorrow's after", () => {
    expect(forecastDay(new Date("2026-12-18T00:30:00Z"))).toBe("2026-12-18");
    expect(forecastDay(new Date("2026-12-18T08:00:00Z"))).toBe("2026-12-19");
  });

  it("asks for every belt in one request and reads each from 05:00", async () => {
    const hours = Array.from({ length: 48 }, (_, i) =>
      `2026-12-18T${String(i % 24).padStart(2, "0")}:00`.replace(
        "2026-12-18",
        i < 24 ? "2026-12-18" : "2026-12-19",
      ),
    );
    let asked = "";
    const fetcher = (async (url: string) => {
      asked = url;
      const points = zones.map((_, n) => ({
        hourly: {
          time: hours,
          visibility: hours.map((_, i) =>
            n === 0 && i >= 5 && i < 9 ? 150 : 24_000,
          ),
        },
      }));
      return new Response(JSON.stringify(points), { status: 200 });
    }) as unknown as typeof fetch;
    const f = await fetchForecast(
      zones,
      new Date("2026-12-18T00:30:00Z"),
      fetcher,
    );
    expect(asked).toContain("hourly=visibility");
    expect(asked).toContain("timezone=Asia%2FKolkata");
    expect(
      new URL(asked).searchParams.get("latitude")!.split(","),
    ).toHaveLength(zones.length);
    expect(f.day).toBe("2026-12-18");
    expect(f.belts[0]!.pick).toEqual({ how: "closed", hours: 4 });
    expect(f.belts.slice(1).every((b) => b.pick === null)).toBe(true);
    expect(morningVisibility({}, "2026-12-18")).toEqual([]);
    expect(beltCentre(zones[0]!).lat).toBeGreaterThan(20);
  });

  it("explains a refusal from the forecast service", async () => {
    const fetcher = (async () =>
      new Response(
        JSON.stringify({
          error: true,
          reason: "Daily API request limit exceeded",
        }),
        { status: 429 },
      )) as unknown as typeof fetch;
    await expect(fetchForecast(zones, new Date(), fetcher)).rejects.toThrow(
      /limit exceeded/,
    );
  });
});
