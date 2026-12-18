import type { FogZone } from "../../../packages/contracts/src/index";

/**
 * Today's real fog forecast for each belt of road, from Open-Meteo's free
 * hourly visibility forecast (no key needed), turned into the same choices a
 * visitor can make by hand. Fetched by the visitor's browser, so each
 * visitor's requests count against their own address's daily limit.
 */

export const FORECAST_SOURCE = "Open-Meteo hourly visibility forecast";
export const FORECAST_URL = "https://open-meteo.com/en/docs";

export type How = "closed" | "thick" | "light";

/** Visibility, in metres, below which each kind of fog is assumed. */
export const THRESHOLDS: { how: How; belowMetres: number }[] = [
  { how: "closed", belowMetres: 200 },
  { how: "thick", belowMetres: 500 },
  { how: "light", belowMetres: 1000 },
];

/** The simulated day starts at 05:00 local time. */
export const DAY_START_HOUR = 5;
const MAX_HOURS = 6;

export interface BeltForecast {
  zoneId: string;
  /** Visibility in metres for each hour from 05:00, as forecast. */
  visibility: number[];
  /** The fog to add, or null for a clear morning on this belt. */
  pick: { how: How; hours: number } | null;
}

export interface Forecast {
  /** The local date forecast, YYYY-MM-DD. */
  day: string;
  fetchedAt: string;
  belts: BeltForecast[];
}

/** The middle of a belt, for the forecast point. */
export function beltCentre(z: FogZone): { lat: number; lng: number } {
  const ring = z.polygon.slice(0, -1);
  const lng = ring.reduce((n, p) => n + p[0]!, 0) / ring.length;
  const lat = ring.reduce((n, p) => n + p[1]!, 0) / ring.length;
  return {
    lat: Math.round(lat * 1000) / 1000,
    lng: Math.round(lng * 1000) / 1000,
  };
}

/** The worst fog in a visibility reading, or null when it is clear. */
export function fogFor(metres: number): How | null {
  return THRESHOLDS.find((t) => metres < t.belowMetres)?.how ?? null;
}

/**
 * The fog for a morning: from 05:00, the run of foggy hours (up to six,
 * rounded up to 2, 4 or 6 hours, the lengths the page offers) at its worst.
 */
export function pickFor(visibility: readonly number[]): BeltForecast["pick"] {
  let hours = 0;
  let worst: How | null = null;
  const rank: Record<How, number> = { light: 1, thick: 2, closed: 3 };
  for (const v of visibility.slice(0, MAX_HOURS)) {
    const how = fogFor(v);
    if (!how) break;
    hours += 1;
    if (!worst || rank[how] > rank[worst]) worst = how;
  }
  if (!worst || hours === 0) return null;
  return { how: worst, hours: Math.min(6, Math.ceil(hours / 2) * 2) };
}

/** Which local day to forecast: today until 11:00, then tomorrow morning. */
export function forecastDay(now: Date): string {
  const ist = new Date(now.getTime() + 5.5 * 3600_000);
  if (ist.getUTCHours() >= 11) ist.setUTCDate(ist.getUTCDate() + 1);
  return ist.toISOString().slice(0, 10);
}

/** The local (IST) date of a moment, YYYY-MM-DD. */
function istDate(now: Date): string {
  return new Date(now.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10);
}

/**
 * The forecast's title, by the day it covers: this morning until 11:00 IST,
 * then tomorrow morning.
 */
export function forecastTitle(now: Date, day = forecastDay(now)): string {
  return day === istDate(now)
    ? "This morning's forecast"
    : "Tomorrow morning's forecast";
}

/** "Friday 18 December" for a YYYY-MM-DD date. */
export function forecastDateLabel(day: string): string {
  return new Date(`${day}T00:00:00Z`).toLocaleDateString("en-GB", {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  });
}

/** "10:42 IST": when a forecast was read, in India's time. */
export function readAtLabel(fetchedAt: string): string {
  const ist = new Date(new Date(fetchedAt).getTime() + 5.5 * 3600_000);
  return `${ist.toISOString().slice(11, 16)} IST`;
}

const HOW_WORDS: Record<How, string> = {
  closed: "road closed",
  thick: "thick fog",
  light: "light fog",
};

/** "Under 200 m: road closed · under 500 m: thick fog · under 1 km: light fog". */
export function thresholdsLine(): string {
  return THRESHOLDS.map(
    (t, i) =>
      `${i ? "under" : "Under"} ${t.belowMetres >= 1000 ? `${t.belowMetres / 1000} km` : `${t.belowMetres} m`}: ${HOW_WORDS[t.how]}`,
  ).join(" · ");
}

interface OpenMeteoPoint {
  hourly?: { time?: string[]; visibility?: (number | null)[] };
}

/** Reads one point's hourly series from 05:00 on `day`. */
export function morningVisibility(
  point: OpenMeteoPoint,
  day: string,
): number[] {
  const time = point.hourly?.time ?? [];
  const vis = point.hourly?.visibility ?? [];
  const start = time.indexOf(
    `${day}T${String(DAY_START_HOUR).padStart(2, "0")}:00`,
  );
  if (start < 0) return [];
  return vis
    .slice(start, start + 12)
    .map((v) => (typeof v === "number" ? v : Infinity));
}

/** Fetches the forecast for every belt in one request. */
export async function fetchForecast(
  zones: readonly FogZone[],
  now = new Date(),
  fetcher: typeof fetch = fetch,
): Promise<Forecast> {
  const centres = zones.map(beltCentre);
  const url =
    "https://api.open-meteo.com/v1/forecast?" +
    new URLSearchParams({
      latitude: centres.map((c) => c.lat).join(","),
      longitude: centres.map((c) => c.lng).join(","),
      hourly: "visibility",
      timezone: "Asia/Kolkata",
      forecast_days: "2",
    }).toString();
  const response = await fetcher(url);
  if (!response.ok) {
    let reason = `the forecast service answered ${response.status}`;
    try {
      const body = (await response.json()) as { reason?: string };
      if (body.reason) reason = body.reason;
    } catch {
      // Keep the status.
    }
    throw new Error(reason);
  }
  const json = (await response.json()) as OpenMeteoPoint | OpenMeteoPoint[];
  const points = Array.isArray(json) ? json : [json];
  const day = forecastDay(now);
  return {
    day,
    fetchedAt: now.toISOString(),
    belts: zones.map((z, i) => {
      const visibility = morningVisibility(points[i] ?? {}, day);
      return { zoneId: z.id, visibility, pick: pickFor(visibility) };
    }),
  };
}
