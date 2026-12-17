import type {
  RecoveryComparison,
  RecoveryOption,
  Strategy,
} from "../../../contracts/src/index";

/**
 * Ranking recovery options. Pure: the same options always rank the same way.
 *
 * - Possible options come first, cheapest first by their known total.
 * - Ties go to the option that leaves orders less late, then to one that
 *   needs no explicit approval (it makes no other order late), then to the
 *   simpler kind of plan, then by ID.
 * - The cheapest possible option is recommended. When it, or any other
 *   possible option, has an unknown cost the comparison is partial: the
 *   recommendation is the lowest known cost, and the page says so.
 * - An option that needs approval may still be recommended: its late
 *   penalty is already in its cost, and the dispatcher must accept it
 *   explicitly before it can be approved.
 */

/** Simpler plans first when everything else is equal. */
export const STRATEGY_ORDER: Record<Strategy, number> = {
  wait: 0,
  detour: 1,
  substitute: 2,
  pickup: 3,
  split: 4,
};

const worstLate = (o: RecoveryOption) =>
  Math.max(...o.arrivals.map((a) => a.minutesLate));

/** Orders two options by the ranking rules above. */
export function rankOrder(a: RecoveryOption, b: RecoveryOption): number {
  return (
    Number(b.feasible) - Number(a.feasible) ||
    (a.feasible ? a.totalPaise - b.totalPaise : 0) ||
    worstLate(a) - worstLate(b) ||
    a.approvals.length - b.approvals.length ||
    STRATEGY_ORDER[a.strategy] - STRATEGY_ORDER[b.strategy] ||
    a.id.localeCompare(b.id)
  );
}

/**
 * Possible options cheapest first, ruled-out ones after, with the
 * recommendation, what it saves against each other possible option, and the
 * kinds of plan that do not apply here.
 */
export function compareOptions(
  orderId: string,
  minute: number,
  options: RecoveryOption[],
  routesConsidered = 0,
  notOffered: RecoveryComparison["notOffered"] = [],
): RecoveryComparison {
  const sorted = [...options].sort(rankOrder);
  const feasible = sorted.filter((o) => o.feasible);
  const best = feasible[0];
  return {
    orderId,
    minute,
    options: sorted,
    recommendedId: best?.id ?? null,
    partial: feasible.some((o) => o.partial),
    savings: best
      ? feasible.slice(1).map((o) => ({
          optionId: o.id,
          paise: o.totalPaise - best.totalPaise,
          partial: o.partial || best.partial,
        }))
      : [],
    routesConsidered,
    notOffered,
  };
}
