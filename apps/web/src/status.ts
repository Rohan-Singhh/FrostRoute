import {
  HORIZON_MINUTE,
  type Disruption,
  type NetworkSnapshot,
  type RunView,
} from "../../../packages/contracts/src/index";
import {
  breakdownWindow,
  type OrderImpact,
} from "../../../packages/engine/src/index";
import { approvedLate } from "./story";

/**
 * One status per order, used everywhere the page says how a delivery is
 * doing: the banner, the delivery list, the figures and the final summary.
 * Built from the run's own state, never from what screen the visitor is on.
 *
 * - on-time: will arrive by its deadline (maybe later than planned).
 * - trouble-expected: something scheduled (a breakdown ahead) will make it
 *   late, but it has not happened yet.
 * - decision-needed: it will miss its deadline, the cause has happened, and
 *   no approved plan covers it.
 * - recovery-underway: an approved plan is carrying it (on time or late, as
 *   approved).
 * - delivered-on-time / delivered-late: arrived; a missed deadline stays
 *   missed.
 * - not-delivered: the day ended without it.
 */
export type OrderState =
  | "on-time"
  | "trouble-expected"
  | "decision-needed"
  | "recovery-underway"
  | "delivered-on-time"
  | "delivered-late"
  | "not-delivered";

export interface OrderStatus {
  orderId: string;
  customer: string;
  state: OrderState;
  /** Arrival, or the expected arrival. */
  eta: number;
  deadlineMinute: number;
  /** Minutes past the deadline: now expected, or as delivered. */
  minutesLate: number;
  /** Later than planned, though maybe still on time. */
  delayed: boolean;
  /** For trouble-expected: when the first cause happens. */
  causeMinute: number | null;
  tone: "ok" | "warn" | "bad" | "info";
}

const customerOf = (s: NetworkSnapshot, orderId: string) => {
  const o = s.orders.find((x) => x.id === orderId);
  return s.locations.find((l) => l.id === o?.customerId)?.name ?? orderId;
};

/** When a disruption starts doing what it does: a breakdown when the truck stops. */
export function causeStart(s: NetworkSnapshot, d: Disruption): number {
  if (d.kind === "breakdown") {
    return breakdownWindow(s, d)?.startMinute ?? d.startMinute;
  }
  return d.startMinute;
}

/** The status of one order at a minute. */
export function orderStatus(
  run: Pick<RunView, "receipts">,
  s: NetworkSnapshot,
  impact: OrderImpact,
  minute: number,
): OrderStatus {
  const base = {
    orderId: impact.orderId,
    customer: customerOf(s, impact.orderId),
    eta: impact.revisedEta,
    deadlineMinute: impact.deadlineMinute,
    minutesLate: impact.minutesLate,
    delayed: impact.revisedEta > impact.originalEta,
    causeMinute: null as number | null,
  };
  if (impact.delivered) {
    return impact.minutesLate > 0
      ? { ...base, state: "delivered-late", tone: "bad" }
      : { ...base, state: "delivered-on-time", tone: "ok" };
  }
  if (minute >= HORIZON_MINUTE) {
    return { ...base, state: "not-delivered", tone: "bad" };
  }
  const covered = run.receipts.some((r) => r.orderIds.includes(impact.orderId));
  if (covered && approvedLate(run.receipts, impact)) {
    return { ...base, state: "recovery-underway", tone: "info" };
  }
  if (impact.status === "threatened") {
    // Still ahead: every cause of the lateness is yet to happen.
    const starts = s.disruptions
      .filter((d) => impact.disruptionIds.includes(d.id))
      .map((d) => causeStart(s, d));
    const first = starts.length ? Math.min(...starts) : minute;
    if (starts.length && starts.every((m) => m > minute)) {
      return {
        ...base,
        state: "trouble-expected",
        causeMinute: first,
        tone: "warn",
      };
    }
    return { ...base, state: "decision-needed", tone: "bad" };
  }
  if (covered) return { ...base, state: "recovery-underway", tone: "info" };
  return { ...base, state: "on-time", tone: base.delayed ? "warn" : "ok" };
}

/** Every order's status, the most urgent first. */
export function orderStatuses(
  run: Pick<RunView, "receipts">,
  s: NetworkSnapshot,
  impacts: readonly OrderImpact[],
  minute: number,
): OrderStatus[] {
  const rank: Record<OrderState, number> = {
    "decision-needed": 0,
    "trouble-expected": 1,
    "recovery-underway": 2,
    "not-delivered": 3,
    "delivered-late": 4,
    "on-time": 5,
    "delivered-on-time": 6,
  };
  return impacts
    .map((i) => orderStatus(run, s, i, minute))
    .sort(
      (a, b) =>
        rank[a.state] - rank[b.state] ||
        b.minutesLate - a.minutesLate ||
        a.orderId.localeCompare(b.orderId),
    );
}

/** A status in a few words: "Delivered late, 1 h 3 min". */
export const STATE_LABEL: Record<OrderState, string> = {
  "on-time": "On time",
  "trouble-expected": "Trouble expected",
  "decision-needed": "Decision needed",
  "recovery-underway": "Recovery underway",
  "delivered-on-time": "Delivered on time",
  "delivered-late": "Delivered late",
  "not-delivered": "Not delivered today",
};

/**
 * The minute the guided demo should stop for a decision: now if an order
 * already needs one, else when the first expected trouble happens, else null.
 */
export function decisionMinute(
  run: Pick<RunView, "receipts">,
  s: NetworkSnapshot,
  impacts: readonly OrderImpact[],
  minute: number,
): number | null {
  const all = orderStatuses(run, s, impacts, minute);
  if (all.some((o) => o.state === "decision-needed")) return minute;
  const ahead = all
    .filter((o) => o.state === "trouble-expected" && o.causeMinute !== null)
    .map((o) => Math.ceil(o.causeMinute!));
  return ahead.length ? Math.min(...ahead) : null;
}

/** How the day went, or is going, for the final summary. */
export interface DayOutcome {
  /** Every order delivered, or the day is over. */
  finished: boolean;
  onTime: OrderStatus[];
  missed: OrderStatus[];
  undelivered: OrderStatus[];
  /** "All deliveries on time" or "Completed with 1 missed deadline". */
  headline: string;
  /** Sum of every approved plan's extra cost, in paise. */
  extraCostPaise: number;
}

export function dayOutcome(
  run: Pick<RunView, "receipts">,
  s: NetworkSnapshot,
  impacts: readonly OrderImpact[],
  minute: number,
): DayOutcome {
  const all = orderStatuses(run, s, impacts, minute);
  const missed = all.filter((o) => o.state === "delivered-late");
  const undelivered = all.filter((o) => o.state === "not-delivered");
  const onTime = all.filter((o) => o.state === "delivered-on-time");
  const finished =
    minute >= HORIZON_MINUTE ||
    all.every(
      (o) => o.state === "delivered-on-time" || o.state === "delivered-late",
    );
  const bad = missed.length + undelivered.length;
  const headline = !finished
    ? "The day is still running"
    : bad === 0
      ? "All deliveries on time"
      : `Completed with ${bad} missed deadline${bad === 1 ? "" : "s"}`;
  return {
    finished,
    onTime,
    missed,
    undelivered,
    headline,
    extraCostPaise: run.receipts.reduce((n, r) => n + r.totalPaise, 0),
  };
}
