import {
  HealthSchema,
  type Health,
} from "../../../packages/contracts/src/index";

/** Empty means same origin, which the Vite dev server answers locally. */
export const apiBase = (import.meta.env.VITE_API_URL ?? "").replace(/\/+$/, "");

export type HealthResult =
  { kind: "health"; health: Health } | { kind: "unreachable"; detail: string };

/** GET /health. 200 and 503 both carry a typed body; anything else is unreachable. */
export async function fetchHealth(signal: AbortSignal): Promise<HealthResult> {
  let response: Response;
  try {
    response = await fetch(`${apiBase}/health`, { signal, cache: "no-store" });
  } catch (error) {
    if (signal.aborted) return { kind: "unreachable", detail: "Timed out" };
    return {
      kind: "unreachable",
      detail: error instanceof Error ? error.message : "Network error",
    };
  }
  if (response.status !== 200 && response.status !== 503) {
    return { kind: "unreachable", detail: `HTTP ${response.status}` };
  }
  const body: unknown = await response.json().catch(() => null);
  const parsed = HealthSchema.safeParse(body);
  if (!parsed.success) {
    return { kind: "unreachable", detail: "Unexpected response" };
  }
  return { kind: "health", health: parsed.data };
}
