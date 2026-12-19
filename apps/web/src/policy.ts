import type {
  NetworkSnapshot,
  OrderPlans,
  RecoveryOption,
} from "../../../packages/contracts/src/index";
import { money } from "./costs";
import { clockAt } from "./format";

/**
 * Which plan the decision screen shows first, and why, as one visible rule
 * per order:
 *
 * - must-meet (a hard deadline, like the hospital's): the cheapest possible
 *   plan that arrives on time. If none does, nothing is chosen for the
 *   dispatcher: every plan is late, and approving one needs an explicit
 *   acceptance of the missed deadline.
 * - delay-allowed (a soft deadline): the engine's recommendation, the lowest
 *   total cost with the late penalty counted.
 */
export type DeliveryPolicy = "must-meet" | "delay-allowed";

type Comparison = OrderPlans["comparison"];

export function policyFor(s: NetworkSnapshot, orderId: string): DeliveryPolicy {
  const o = s.orders.find((x) => x.id === orderId);
  return o?.deadlineType === "hard" ? "must-meet" : "delay-allowed";
}

const lateFor = (o: RecoveryOption, orderId: string) =>
  o.arrivals.find((a) => a.orderId === orderId)?.minutesLate ?? 0;
const lastEta = (o: RecoveryOption) =>
  Math.max(...o.arrivals.map((a) => a.eta));

/** Possible plans that deliver this order on time, cheapest first. */
export function onTimePlans(c: Comparison): RecoveryOption[] {
  return c.options
    .filter((o) => o.feasible && lateFor(o, c.orderId) === 0)
    .sort(
      (a, b) =>
        a.totalPaise - b.totalPaise ||
        lastEta(a) - lastEta(b) ||
        a.id.localeCompare(b.id),
    );
}

export interface FirstChoice {
  policy: DeliveryPolicy;
  /** The plan to select first, or null when the dispatcher must choose. */
  optionId: string | null;
  /** True for must-meet when no possible plan arrives on time. */
  noneOnTime: boolean;
  /** The badge on the first plan: "Cheapest plan that meets 16:30". */
  badge: string | null;
  /** The rule in one sentence, shown above the plans. */
  rule: string;
}

export function firstChoice(
  s: NetworkSnapshot,
  c: Comparison,
  clockStartLabel: string,
): FirstChoice {
  const policy = policyFor(s, c.orderId);
  const order = s.orders.find((o) => o.id === c.orderId);
  const deadline = order
    ? clockAt(order.deadlineMinute, clockStartLabel).replace(/ .*$/, "")
    : "the deadline";
  if (policy === "must-meet") {
    const first = onTimePlans(c)[0];
    return first
      ? {
          policy,
          optionId: first.id,
          noneOnTime: false,
          badge: `Cheapest plan that meets ${deadline}`,
          rule: `This delivery must arrive by ${deadline}: the cheapest plan that does comes first.`,
        }
      : {
          policy,
          optionId: null,
          noneOnTime: true,
          badge: null,
          rule: `No plan meets ${deadline}. Every option arrives late: dispatch must step in and choose the least-bad one.`,
        };
  }
  return {
    policy,
    optionId: c.recommendedId,
    noneOnTime: false,
    badge: c.recommendedId ? "Lowest total cost, late penalty included" : null,
    rule: `This delivery may arrive after ${deadline} for a penalty: the lowest total cost, the late penalty included, comes first.`,
  };
}

/**
 * A plan that leaves a must-meet delivery late needs the dispatcher to
 * accept the missed deadline before it can be approved.
 */
export function needsLateAcceptance(
  s: NetworkSnapshot,
  c: Comparison,
  o: RecoveryOption,
): boolean {
  return policyFor(s, c.orderId) === "must-meet" && lateFor(o, c.orderId) > 0;
}

export interface DeadlineWhy {
  /** "Why is 16:30 a hard deadline?" */
  heading: string;
  /** The customer's reason, from the order (invented demo data says so). */
  reason: string;
  /** "Late fee in the contract: ₹500 an hour", or null when there is none. */
  lateFee: string | null;
}

/**
 * Why an order's deadline matters, from the order itself, kept apart from
 * its late fee: the fee is what a late arrival costs, the reason is why the
 * customer cannot wait. Null when the order gives no reason.
 */
export function deadlineWhy(
  s: NetworkSnapshot,
  orderId: string,
  clockStartLabel: string,
): DeadlineWhy | null {
  const o = s.orders.find((x) => x.id === orderId);
  if (!o?.deadlineReason) return null;
  const time = clockAt(o.deadlineMinute, clockStartLabel).replace(/ .*$/, "");
  return {
    heading:
      o.deadlineType === "hard"
        ? `Why is ${time} a hard deadline?`
        : `Why does ${time} matter?`,
    reason: o.deadlineReason,
    lateFee:
      o.latePenaltyPaisePerHour > 0
        ? `Late fee in the contract: ${money(o.latePenaltyPaisePerHour)} an hour`
        : null,
  };
}
