import type { CostLine } from "../../../packages/contracts/src/index";
import type { DayEvent } from "./events";
import type { WaitingArrival } from "./story";

/**
 * Remembers this browser's run so a refresh reopens it. Each browser profile
 * has its own storage, so two browsers hold two independent runs.
 * The token is a bearer secret for synthetic demo data only.
 */
const KEY = "frostroute.run.v1";

export interface SavedRun {
  runId: string;
  token: string;
}

export function loadSavedRun(): SavedRun | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(KEY) ?? "null");
    if (
      value &&
      typeof value === "object" &&
      typeof (value as SavedRun).runId === "string" &&
      typeof (value as SavedRun).token === "string"
    ) {
      return value as SavedRun;
    }
  } catch {
    // Corrupt or unavailable storage: behave as if nothing is saved.
  }
  return null;
}

export function saveRun(run: SavedRun): void {
  localStorage.setItem(KEY, JSON.stringify(run));
}

export function forgetRun(): void {
  localStorage.removeItem(KEY);
}

/**
 * The cost lines of an approved plan, kept by receipt so the tracking step
 * can show how its price was worked out after a refresh. The receipt itself
 * stores the total; these are the lines the visitor saw when approving.
 */
export interface SavedCosts {
  lines: CostLine[];
  totalPaise: number;
  partial: boolean;
  /**
   * What waiting would have given, per order, when the plan was approved:
   * the "without recovery" line of the day's result.
   */
  waiting?: WaitingArrival[];
}

const costsKey = (receiptId: string) => `frostroute.costs.v1.${receiptId}`;

export function saveCosts(receiptId: string, costs: SavedCosts): void {
  try {
    localStorage.setItem(costsKey(receiptId), JSON.stringify(costs));
  } catch {
    // Storage full or unavailable: the breakdown just isn't kept.
  }
}

export function loadCosts(receiptId: string): SavedCosts | null {
  try {
    const value = JSON.parse(
      localStorage.getItem(costsKey(receiptId)) ?? "null",
    ) as SavedCosts | null;
    return value && Array.isArray(value.lines) ? value : null;
  } catch {
    return null;
  }
}

/**
 * The events the day started with, kept by run so "Replay from the
 * decision" can reset the run and add the same events again (with new IDs).
 */
const eventsKey = (runId: string) => `frostroute.day.v1.${runId}`;

export function saveDayEvents(runId: string, events: DayEvent[]): void {
  try {
    localStorage.setItem(eventsKey(runId), JSON.stringify(events));
  } catch {
    // Storage full or unavailable: replay is just not offered.
  }
}

export function loadDayEvents(runId: string): DayEvent[] | null {
  try {
    const value: unknown = JSON.parse(
      localStorage.getItem(eventsKey(runId)) ?? "null",
    );
    return Array.isArray(value) &&
      value.every(
        (e) =>
          e &&
          typeof e === "object" &&
          typeof (e as DayEvent).kind === "string" &&
          typeof (e as DayEvent).eventId === "string",
      )
      ? (value as DayEvent[])
      : null;
  } catch {
    return null;
  }
}

/** The same events with fresh IDs, so the API treats them as new. */
export function freshEvents(events: readonly DayEvent[]): DayEvent[] {
  return events.map((e) => ({ ...e, eventId: crypto.randomUUID() }));
}

/**
 * What doing nothing costs an order, worked out when the dispatcher chose to
 * continue without a recovery plan: the waiting plan's whole cost, of which
 * the late penalty. The day's result shows it, so a delay never reads as free.
 */
export interface DelayCost {
  orderId: string;
  totalPaise: number;
  penaltyPaise: number;
}

const delayKey = (runId: string) => `frostroute.delay.v1.${runId}`;

export function saveDelayCosts(runId: string, costs: DelayCost[]): void {
  try {
    localStorage.setItem(delayKey(runId), JSON.stringify(costs));
  } catch {
    // Storage full or unavailable: the result falls back to the penalty.
  }
}

export function loadDelayCosts(runId: string): DelayCost[] {
  try {
    const value: unknown = JSON.parse(
      localStorage.getItem(delayKey(runId)) ?? "[]",
    );
    return Array.isArray(value)
      ? value.filter(
          (c): c is DelayCost =>
            !!c &&
            typeof c === "object" &&
            typeof (c as DelayCost).orderId === "string" &&
            Number.isInteger((c as DelayCost).totalPaise) &&
            Number.isInteger((c as DelayCost).penaltyPaise),
        )
      : [];
  } catch {
    return [];
  }
}
