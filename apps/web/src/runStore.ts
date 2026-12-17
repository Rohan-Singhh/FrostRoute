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
