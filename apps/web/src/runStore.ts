import type { CostLine } from "../../../packages/contracts/src/index";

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
