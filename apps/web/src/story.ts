import {
  HORIZON_MINUTE,
  type NetworkSnapshot,
  type OrderPlans,
  type RunView,
} from "../../../packages/contracts/src/index";
import {
  advanceTo,
  breakdownsAhead,
  effectStart,
  knownAt,
  orderImpacts,
  type OrderImpact,
} from "../../../packages/engine/src/index";
import { duration } from "./costs";
import {
  STATE_LABEL,
  decisionMinute,
  orderStatuses,
  type OrderStatus,
} from "./status";

/**
 * Plain-language lines about the run, built from its state. Nothing here
 * knows the demo's times: every number comes from the engine's impacts.
 */

export type Tone = "ok" | "warn" | "bad";

/**
 * Was this lateness approved? An approval that accepted a late arrival
 * settles the order, until more fog makes it later than approved.
 */
export function approvedLate(
  receipts: readonly {
    arrivals: readonly { orderId: string; eta: number }[];
  }[],
  impact: OrderImpact,
): boolean {
  return receipts.some((r) =>
    r.arrivals.some(
      (a) => a.orderId === impact.orderId && impact.revisedEta <= a.eta,
    ),
  );
}

/** Orders that will miss their deadline and nobody has approved that. */
export function ordersAtRisk(
  receipts: Parameters<typeof approvedLate>[0],
  impacts: readonly OrderImpact[],
): OrderImpact[] {
  return impacts.filter(
    (i) => i.status === "threatened" && !approvedLate(receipts, i),
  );
}

export interface OrderLine {
  orderId: string;
  /** "100 cartons of thermal blankets for Lucknow city hospital" */
  what: string;
  impact: OrderImpact;
  tone: Tone;
  /** "Fog on Yamuna Expressway belt, Jewar to Agra", when fog changed it. */
  cause?: string;
}

const RISK: Record<OrderImpact["status"], number> = {
  threatened: 3,
  late: 2,
  delayed: 1,
  "on-time": 0,
};

export function orderLines(
  s: NetworkSnapshot,
  impacts: OrderImpact[],
): OrderLine[] {
  const place = new Map(s.locations.map((l) => [l.id, l.name]));
  return impacts
    .map((impact): OrderLine => {
      const order = s.orders.find((o) => o.id === impact.orderId)!;
      const sku = s.skus.find((k) => k.id === order.skuId);
      const item = (sku?.name ?? order.skuId).split(/[,(]/)[0]!.trim();
      const zones = impact.disruptionIds
        .map((id) => s.disruptions.find((d) => d.id === id)?.zoneId)
        .map((z) => s.fogZones.find((f) => f.id === z)?.name)
        .filter((n): n is string => !!n);
      return {
        orderId: order.id,
        what: `${order.quantity} cartons of ${item.toLowerCase()} for ${place.get(order.customerId) ?? order.customerId}`,
        impact,
        tone:
          impact.status === "threatened" || impact.status === "late"
            ? "bad"
            : impact.status === "delayed"
              ? "warn"
              : "ok",
        cause: zones.length
          ? `Fog on the ${[...new Set(zones)].join(" and the ")}`
          : undefined,
      };
    })
    .sort((a, b) => {
      const ra = RISK[a.impact.status];
      const rb = RISK[b.impact.status];
      if (ra !== rb) return rb - ra;
      // Then hard deadlines and priority orders first.
      const oa = s.orders.find((o) => o.id === a.orderId)!;
      const ob = s.orders.find((o) => o.id === b.orderId)!;
      const weight = (o: typeof oa) =>
        (o.deadlineType === "hard" ? 2 : 0) +
        (o.priority === "priority" ? 1 : 0);
      return weight(ob) - weight(oa) || a.orderId.localeCompare(b.orderId);
    });
}

/** The one sentence at the top of the page: the order most at risk. */
export function situation(
  line: OrderLine | undefined,
  at: (minute: number) => string,
): { tone: Tone; text: string } {
  if (!line) return { tone: "ok", text: "No deliveries are planned." };
  const i = line.impact;
  const deadline = `${at(i.deadlineMinute)} ${i.deadlineType} deadline`;
  const because = line.cause ? `${line.cause}: ` : "";
  switch (i.status) {
    case "threatened":
      return {
        tone: "bad",
        text: `${because}${line.what} now arrive ${at(i.revisedEta)}, ${i.minutesLate} min past the ${deadline}.`,
      };
    case "late":
      return {
        tone: "bad",
        text: `${because}${line.what} arrived ${at(i.revisedEta)}, ${i.minutesLate} min past the ${deadline}.`,
      };
    case "delayed":
      return {
        tone: "warn",
        text: `${because}${line.what} now arrive ${at(i.revisedEta)}, ${i.delayMinutes} min later than planned but inside the ${deadline}.`,
      };
    default:
      return {
        tone: "ok",
        text: i.delivered
          ? `Delivered: ${line.what} arrived ${at(i.revisedEta)}, ${i.deadlineMinute - i.revisedEta} min before the ${deadline}.`
          : `On time: ${line.what} arrive ${at(i.revisedEta)}, ${i.deadlineMinute - i.revisedEta} min before the ${deadline}.`,
      };
  }
}

/**
 * Where the guided day stops next, so the clock never runs past the moment
 * that matters:
 *
 * - decision: an order needs a decision at this minute (now, or when the
 *   expected trouble happens);
 * - end: nothing needs deciding, and the last delivery arrives at this
 *   minute (the story ends there).
 *
 * Null when every delivery is in: nothing is left to watch.
 * `leaveLate` names orders the dispatcher chose to leave as they are
 * ("Continue without intervention"): they no longer stop the clock.
 */
export type StoryStop = { kind: "decision" | "end"; minute: number };

export function nextStop(
  run: Pick<RunView, "receipts">,
  s: NetworkSnapshot,
  impacts: readonly OrderImpact[],
  minute: number,
  leaveLate: readonly string[] = [],
): StoryStop | null {
  const watched = impacts.filter((i) => !leaveLate.includes(i.orderId));
  const decide = decisionMinute(run, s, watched, minute);
  if (decide !== null) {
    return { kind: "decision", minute: Math.max(minute, decide) };
  }
  return endStop(impacts, minute);
}

/** The story's end: when the last delivery still open arrives. */
function endStop(
  impacts: readonly OrderImpact[],
  minute: number,
): StoryStop | null {
  const open = impacts.filter((i) => !i.delivered);
  if (!open.length) return null;
  const last = Math.ceil(Math.max(...open.map((i) => i.revisedEta)) - 1e-6);
  return {
    kind: "end",
    minute: Math.min(HORIZON_MINUTE, Math.max(minute, last)),
  };
}

/**
 * The next stop for a run as stored, at a (possibly fractional) minute.
 * With `pastDecisions`, orders that need a decision right now are left as
 * they are: the clock goes on until they arrive.
 *
 * Decisions come from the run as the dispatcher knows it (knownAt). A
 * breakdown nobody knows of yet still stops the clock the minute it
 * happens, if an order then needs a decision: the story knows what is
 * coming, the page does not show it before then. The end is when the last
 * delivery really arrives.
 */
export function stopFor(
  run: Pick<RunView, "receipts" | "snapshot" | "settledMinute">,
  minute: number,
  pastDecisions = false,
): StoryStop | null {
  const at = Math.floor(Math.max(minute, run.settledMinute));
  const truth = advanceTo(run.snapshot, at).snapshot;
  const s = knownAt(truth, at);
  const impacts = orderImpacts(s);
  const leaveLate = pastDecisions
    ? orderStatuses(run, s, impacts, at)
        .filter((o) => o.state === "decision-needed")
        .map((o) => o.orderId)
    : [];
  const watched = impacts.filter((i) => !leaveLate.includes(i.orderId));
  const decide = decisionMinute(run, s, watched, at);
  const known: StoryStop | null =
    decide === null ? null : { kind: "decision", minute: Math.max(at, decide) };
  // An order left late stops the clock again only if a breakdown makes it
  // later than it was when it was left.
  const left = new Map(
    impacts
      .filter((i) => leaveLate.includes(i.orderId))
      .map((i) => [i.orderId, i.revisedEta]),
  );
  const surprise = surpriseStop(run, truth, at, left, known?.minute);
  return surprise ?? known ?? endStop(orderImpacts(truth), at);
}

/**
 * The first breakdown still ahead after which an order needs a decision,
 * before `before`: the clock stops at the minute it happens.
 */
function surpriseStop(
  run: Pick<RunView, "receipts">,
  truth: NetworkSnapshot,
  minute: number,
  left: ReadonlyMap<string, number>,
  before = Infinity,
): StoryStop | null {
  const starts = [
    ...new Set(
      breakdownsAhead(truth, minute).map((d) =>
        Math.ceil(effectStart(truth, d) - 1e-6),
      ),
    ),
  ]
    .filter((m) => m < before && m < HORIZON_MINUTE)
    .sort((a, b) => a - b);
  for (const m of starts) {
    const s = knownAt(advanceTo(truth, m).snapshot, m);
    const needed = orderStatuses(run, s, orderImpacts(s), m).some(
      (o) =>
        o.state === "decision-needed" &&
        o.eta > (left.get(o.orderId) ?? -Infinity) + 1e-6,
    );
    if (needed) return { kind: "decision", minute: m };
  }
  return null;
}

/**
 * Can the page say why the clock stops at `until`? Yes for trouble it can
 * see coming, or for the last delivery it expects. No when the stop is for
 * something nobody knows of yet (a breakdown ahead): the page then just
 * says the day is running.
 */
export function stopShown(
  statuses: readonly OrderStatus[],
  impacts: readonly OrderImpact[],
  until: number,
): boolean {
  const expected = statuses.some(
    (o) =>
      o.state === "trouble-expected" &&
      o.causeMinute !== null &&
      Math.ceil(o.causeMinute) === until,
  );
  return expected || endStop(impacts, 0)?.minute === until;
}

/** One order's arrival had nobody stepped in. */
export interface WaitingArrival {
  orderId: string;
  eta: number;
  minutesLate: number;
}

/**
 * What waiting would have given each order of a comparison: the waiting
 * plan's arrivals (the baseline every plan is compared with), or, when
 * waiting is not possible, the order's current expected arrival.
 */
export function withoutRecovery(
  plans: Pick<OrderPlans, "comparison" | "baselineId">,
  impacts: readonly OrderImpact[],
): WaitingArrival[] {
  const c = plans.comparison;
  const wait =
    c.options.find((o) => o.id === plans.baselineId) ??
    c.options.find((o) => o.strategy === "wait" && o.feasible);
  if (wait) {
    return wait.arrivals.map((a) => ({
      orderId: a.orderId,
      eta: a.eta,
      minutesLate: a.minutesLate,
    }));
  }
  const i = impacts.find((x) => x.orderId === c.orderId);
  return i
    ? [{ orderId: i.orderId, eta: i.revisedEta, minutesLate: i.minutesLate }]
    : [];
}

/** An order's status in a few words, with its lateness: "Delivered late (by 1 h 3 min)". */
export function statusText(o: OrderStatus): string {
  const late = duration(o.minutesLate);
  switch (o.state) {
    case "delivered-late":
      return `Delivered late (by ${late})`;
    case "decision-needed":
      return `Decision needed: ${late} late`;
    case "trouble-expected":
      return o.minutesLate > 0
        ? `Trouble expected: ${late} late`
        : STATE_LABEL[o.state];
    case "recovery-underway":
      return o.minutesLate > 0
        ? `Recovery underway: ${late} late, as approved`
        : STATE_LABEL[o.state];
    default:
      return STATE_LABEL[o.state];
  }
}
