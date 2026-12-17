import {
  HORIZON_MINUTE,
  type BaselineSaving,
  type DispatchReview,
  type RecoveryComparison,
  type RecoveryOption,
  type Strategy,
} from "../../../contracts/src/index";

/**
 * Ranking recovery options. Pure: the same options always rank the same way,
 * whatever order they arrive in.
 *
 * - Plans with a hard violation (a closed road, too little stock, another
 *   order with a hard deadline made late...) are ruled out and come last.
 * - Possible plans are ranked by, in turn: how many priority orders they
 *   leave unfulfilled (not delivered within the simulated day), their known
 *   incremental cost, the total minutes late across every order they touch,
 *   the worst single lateness, whether they need explicit approval, the
 *   simpler kind of plan, and finally the plan's ID, which is stable.
 * - Lateness short of an unfulfilled order is already priced by each order's
 *   late penalty, so a plan that arrives later but costs less still wins:
 *   this is what makes the owner's worked example pick the detour once
 *   replenishment is charged.
 * - The best possible plan is recommended: the best of those evaluated, not
 *   a proven optimum. When any possible plan has an unknown cost the
 *   comparison is partial: the recommendation is the lowest known cost.
 * - A plan that needs approval may still be recommended: its late penalty is
 *   already in its cost, and the dispatcher must accept it explicitly.
 */

/** Simpler plans first when everything else is equal. */
export const STRATEGY_ORDER: Record<Strategy, number> = {
  wait: 0,
  detour: 1,
  substitute: 2,
  pickup: 3,
  split: 4,
  rescue: 5,
  recover: 6,
};

const NONE: ReadonlySet<string> = new Set();

const worstLate = (o: RecoveryOption) =>
  Math.max(...o.arrivals.map((a) => a.minutesLate));
const totalLate = (o: RecoveryOption) =>
  o.arrivals.reduce((sum, a) => sum + a.minutesLate, 0);

/** Priority orders a plan would not deliver within the simulated day. */
export function unfulfilledPriority(
  o: RecoveryOption,
  priorityOrderIds: ReadonlySet<string>,
): number {
  return o.arrivals.filter(
    (a) => priorityOrderIds.has(a.orderId) && a.eta > HORIZON_MINUTE,
  ).length;
}

/** Orders two options by the ranking rules above. */
export function rankOrder(
  a: RecoveryOption,
  b: RecoveryOption,
  priorityOrderIds: ReadonlySet<string> = NONE,
): number {
  return (
    Number(b.feasible) - Number(a.feasible) ||
    unfulfilledPriority(a, priorityOrderIds) -
      unfulfilledPriority(b, priorityOrderIds) ||
    (a.feasible ? a.totalPaise - b.totalPaise : 0) ||
    totalLate(a) - totalLate(b) ||
    worstLate(a) - worstLate(b) ||
    a.approvals.length - b.approvals.length ||
    STRATEGY_ORDER[a.strategy] - STRATEGY_ORDER[b.strategy] ||
    a.id.localeCompare(b.id)
  );
}

/**
 * Possible options best first, ruled-out ones after, with the
 * recommendation, what it saves against each other possible option, and the
 * kinds of plan that do not apply here.
 */
export function compareOptions(
  orderId: string,
  minute: number,
  options: RecoveryOption[],
  routesConsidered = 0,
  notOffered: RecoveryComparison["notOffered"] = [],
  priorityOrderIds: readonly string[] = [],
): RecoveryComparison {
  const priority = new Set(priorityOrderIds);
  const sorted = [...options].sort((a, b) => rankOrder(a, b, priority));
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

/** The waiting plan, when it is possible: what every other plan is measured from. */
export function baselineOf(c: RecoveryComparison): RecoveryOption | null {
  return c.options.find((o) => o.strategy === "wait" && o.feasible) ?? null;
}

/**
 * What each other possible plan costs less than waiting (negative: more).
 * Definitive only when neither has an unknown cost; otherwise the figure
 * compares known costs only and must not be shown as a saving.
 */
export function baselineSavings(c: RecoveryComparison): BaselineSaving[] {
  const base = baselineOf(c);
  if (!base) return [];
  return c.options
    .filter((o) => o.feasible && o.id !== base.id)
    .map((o) => ({
      optionId: o.id,
      paise: base.totalPaise - o.totalPaise,
      definitive: !base.partial && !o.partial,
    }));
}

/**
 * When every plan evaluated is ruled out: each distinct reason, and the kinds
 * of plan that do not apply, for a dispatcher to review. Null otherwise.
 */
export function dispatchReview(
  c: RecoveryComparison,
  what = "this order",
): DispatchReview | null {
  if (c.recommendedId !== null) return null;
  const constraints: string[] = [];
  const add = (text: string) => {
    if (!constraints.includes(text)) constraints.push(text);
  };
  for (const o of c.options) for (const r of o.rejections) add(r.message);
  for (const n of c.notOffered) add(n.reason);
  if (!constraints.length)
    add("No plan could be built from where the truck is.");
  const n = c.options.length;
  return {
    message: `None of the ${n} plan${n === 1 ? "" : "s"} evaluated can deliver ${what} today. A dispatcher should review it: call the customer, agree a new deadline or arrange transport outside this network.`,
    constraints,
  };
}
