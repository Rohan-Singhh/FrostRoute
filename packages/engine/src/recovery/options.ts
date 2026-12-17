import type {
  BreakdownOps,
  NetworkSnapshot,
  OptionArrival,
  RateCard,
  RecoveryComparison,
  RecoveryOption,
  Rejection,
  RoadStretches,
  Shipment,
  WarehouseOps,
} from "../../../contracts/src/index";
import { orderImpacts } from "../disruption";
import { holdMinutes, routeTimeline } from "../movement";
import {
  NO_CHANGE,
  priceQuantities,
  tollDelta,
  totalOf,
  type PlanQuantities,
} from "./cost";
import { deadlineApprovals, rejectionsFor } from "./feasibility";
import { compareOptions, rankOrder } from "./rank";
import {
  nodeName,
  orderArrival,
  routeMetres,
  tripMates,
  tripStart,
  type RoutePlan,
  type TripStart,
} from "./trip";
import { waitPlan } from "./strategies/wait";
import { detourPlans } from "./strategies/detour";
import { substitutePlans } from "./strategies/substitute";
import { MAX_PICKUPS, pickupPlans } from "./strategies/pickup";
import { MAX_SPLITS, splitPlans } from "./strategies/split";
import {
  activeBreakdown,
  MAX_RESCUES,
  recoverPlans,
  rescuePlans,
} from "./strategies/rescue";

/**
 * Costed recovery options for orders at risk. Pure: the same snapshot,
 * minute and rates always give the same options in the same order.
 */

export interface RecoveryContext {
  rates: RateCard;
  /** Named stretches of each road, for tolls. Without them tolls are unknown. */
  stretches?: RoadStretches;
  /**
   * How warehouses load, unload and store. Warehouse substitution is offered
   * only when it is given.
   */
  ops?: WarehouseOps;
  /**
   * Breakdown repair times and roadside transfer. Rescue and recovery runs
   * for a broken-down truck are offered only when it is given.
   */
  breakdowns?: BreakdownOps;
}

/** Detours kept per shipment: the cheapest feasible ones. */
export const MAX_DETOURS = 3;

/** A plan before pricing: what it changes and the quantities it costs. */
export type OptionDraft = Omit<
  RecoveryOption,
  "costs" | "totalPaise" | "partial" | "feasible" | "rejections" | "approvals"
> & {
  quantities: PlanQuantities;
  /** Reasons found while building the plan that its changes cannot show (no truck to name, say). */
  rejections?: Rejection[];
};

/** Prices a plan and checks it can be carried out. Every strategy ends here. */
export function priceDraft(
  s: NetworkSnapshot,
  ctx: RecoveryContext,
  draft: OptionDraft,
): RecoveryOption {
  const { quantities, rejections: found = [], ...plan } = draft;
  const costs = priceQuantities(s, ctx.rates, quantities);
  const rejections = [...found, ...rejectionsFor(s, plan, ctx.ops)];
  return {
    ...plan,
    costs,
    ...totalOf(costs),
    feasible: rejections.length === 0,
    rejections,
    approvals: deadlineApprovals(s, ctx.rates, plan),
  };
}

/**
 * The arrival of another order's load on the same truck if the truck arrives
 * at `eta`, measured against its arrival without the plan.
 */
function passengerArrival(
  s: NetworkSnapshot,
  y: Shipment,
  eta: number,
): OptionArrival {
  const order = s.orders.find((o) => o.id === y.orderId)!;
  const rest = Math.max(
    0,
    ...s.shipments
      .filter((o) => o.orderId === order.id && o.id !== y.id)
      .map((o) => o.deliveredMinute ?? routeTimeline(s, o).arriveMinute),
  );
  const without = Math.max(routeTimeline(s, y).arriveMinute, rest);
  const arrives = Math.max(eta, rest);
  return {
    orderId: order.id,
    plannedEta: without,
    eta: arrives,
    minutesLate: Math.max(0, arrives - order.deadlineMinute),
    plannedMinutesLate: Math.max(0, without - order.deadlineMinute),
  };
}

/** A road plan for one shipment, priced against the rest of its original trip. */
export function priceRoutePlan(
  s: NetworkSnapshot,
  ctx: RecoveryContext,
  start: TripStart,
  plan: RoutePlan,
): RecoveryOption {
  const x = start.shipment;
  const eta = plan.timeline.arriveMinute;
  // A repair wait is the same under every plan, so it is not charged.
  const held = holdMinutes(s, plan.timeline.holds);
  const waitingMinutes = Math.round(held.charged);
  // Loads on the same trip ride with this one: same roads, same arrival.
  // Their orders are only passed by: each is measured against its arrival
  // without the plan, so a plan may not make one later unapproved.
  const mates = tripMates(s, x);
  const riders = [x, ...mates];
  const arrival = orderArrival(s, start, eta);
  const arrivals = [
    arrival,
    ...mates
      .filter((y) => y.orderId !== undefined && y.orderId !== x.orderId)
      .map((y) => passengerArrival(s, y, eta)),
  ];
  const unchanged = plan.route.join(",") === start.remaining.join(",");
  return priceDraft(s, ctx, {
    id: plan.id,
    strategy: plan.strategy,
    title: plan.title,
    orderIds: [arrival.orderId],
    changes: {
      reroutes: unchanged
        ? []
        : riders.map((y) => ({
            shipmentId: y.id,
            vehicleId: y.vehicleId,
            fromNodeId: start.nodeId,
            fromMinute: start.minute,
            route: plan.route,
          })),
      newShipments: [],
      stockMoves: [],
    },
    arrivals,
    waitingMinutes,
    warnings: plan.warnings,
    quantities: {
      ...NO_CHANGE,
      distance: [
        {
          vehicleId: x.vehicleId,
          metres: routeMetres(s, plan.route) - start.baselineMetres,
        },
      ],
      drivingMinutes: Math.round(
        eta - start.baselineEta - held.charged - held.repair,
      ),
      waitingMinutes,
      toll: tollDelta(ctx.rates, ctx.stretches, start.remaining, plan.route),
      late: arrivals.map((a) => ({
        orderId: a.orderId,
        minutesLate: a.minutesLate,
        plannedMinutesLate: a.plannedMinutesLate,
      })),
    },
  });
}

/** Kinds of plan checked that do not apply, with the reason. */
export type NotOffered = RecoveryComparison["notOffered"];

/**
 * Wait, the cheapest feasible detours and, with warehouse operations given,
 * every warehouse substitution, the best passing-truck pickups and (when no
 * single warehouse can supply the load) the best splits across two
 * warehouses, for one shipment at a minute.
 */
export function shipmentOptions(
  s: NetworkSnapshot,
  shipmentId: string,
  minute: number,
  ctx: RecoveryContext,
): {
  options: RecoveryOption[];
  routesConsidered: number;
  notOffered: NotOffered;
} {
  const start = tripStart(s, shipmentId, minute);
  if (!start) return { options: [], routesConsidered: 0, notOffered: [] };
  // A load handed over at a hub rides on another truck's trip; it is not
  // re-planned on its own.
  if (start.shipment.handoff) {
    return {
      options: [],
      routesConsidered: 0,
      notOffered: [
        {
          strategy: "detour",
          reason:
            "This load is already on another truck's trip after a handover, so it is not re-planned on its own.",
        },
      ],
    };
  }
  const wait = priceRoutePlan(s, ctx, start, waitPlan(s, start));
  // A broken-down truck cannot move until it is repaired: another road
  // would not help it.
  const broken = activeBreakdown(s, start.shipment.vehicleId, minute);
  const { plans } = broken
    ? { plans: [] as ReturnType<typeof detourPlans>["plans"] }
    : detourPlans(s, start);
  const detours = plans
    .map((p) => priceRoutePlan(s, ctx, start, p))
    .filter((o) => o.feasible)
    .sort(
      (a, b) =>
        a.totalPaise - b.totalPaise ||
        a.arrivals[0]!.eta - b.arrivals[0]!.eta ||
        a.id.localeCompare(b.id),
    )
    .slice(0, MAX_DETOURS);
  const notOffered: NotOffered = [];
  if (broken) {
    notOffered.push({
      strategy: "detour",
      reason: `${s.vehicles.find((v) => v.id === start.shipment.vehicleId)?.name ?? start.shipment.vehicleId} cannot move until it is repaired, so another road would not help.`,
    });
  }
  const best = (drafts: OptionDraft[], most: number) =>
    drafts
      .map((d) => priceDraft(s, ctx, d))
      .sort(rankOrder)
      .slice(0, most);
  let substitutes: RecoveryOption[] = [];
  let pickups: RecoveryOption[] = [];
  let splits: RecoveryOption[] = [];
  let rescues: RecoveryOption[] = [];
  // A truck carrying other orders' loads on this trip is not diverted or
  // emptied for one of them: only plans that move the whole truck apply.
  const mates = tripMates(s, start.shipment);
  if (ctx.ops && mates.length) {
    const truck =
      s.vehicles.find((v) => v.id === start.shipment.vehicleId)?.name ??
      start.shipment.vehicleId;
    const reason = `${truck} also carries ${mates.length === 1 ? "another order's load" : `${mates.length} other orders' loads`} on this trip, so its load is not taken off for one order.`;
    for (const strategy of ["substitute", "pickup", "split"] as const) {
      notOffered.push({ strategy, reason });
    }
  } else if (ctx.ops) {
    const withOps = { ...ctx, ops: ctx.ops };
    substitutes = substitutePlans(s, start, minute, withOps).map((d) =>
      priceDraft(s, ctx, d),
    );
    const pickup = pickupPlans(s, start, minute, withOps);
    pickups = best(pickup.drafts, MAX_PICKUPS);
    if (pickup.reason) {
      notOffered.push({ strategy: "pickup", reason: pickup.reason });
    }
    if (broken && ctx.breakdowns) {
      const withBreakdowns = { ...withOps, breakdowns: ctx.breakdowns };
      rescues = [
        ...best(rescuePlans(s, start, minute, withBreakdowns), MAX_RESCUES),
        ...best(recoverPlans(s, start, minute, withBreakdowns), MAX_RESCUES),
      ];
    }
    // A split only helps when no single warehouse can send the whole load.
    const whole = substitutes.find((o) => o.feasible);
    if (whole) {
      notOffered.push({
        strategy: "split",
        reason: `${nodeName(s, whole.substitution!.supply.warehouseId)} can send the whole load, so the order is not split.`,
      });
    } else {
      const split = splitPlans(s, start, minute, withOps);
      splits = best(split.drafts, MAX_SPLITS);
      if (split.reason) {
        notOffered.push({ strategy: "split", reason: split.reason });
      }
    }
  }
  return {
    options: [
      wait,
      ...detours,
      ...substitutes,
      ...pickups,
      ...splits,
      ...rescues,
    ],
    routesConsidered: plans.length,
    notOffered,
  };
}

/** Every option for an order's undelivered shipments, compared. Null when none can change. */
export function orderRecovery(
  s: NetworkSnapshot,
  orderId: string,
  minute: number,
  ctx: RecoveryContext,
): RecoveryComparison | null {
  const options: RecoveryOption[] = [];
  const notOffered: NotOffered = [];
  let considered = 0;
  for (const x of s.shipments) {
    if (x.orderId !== orderId || x.status === "delivered") continue;
    const found = shipmentOptions(s, x.id, minute, ctx);
    options.push(...found.options);
    considered += found.routesConsidered;
    for (const n of found.notOffered) {
      if (
        !notOffered.some(
          (o) => o.strategy === n.strategy && o.reason === n.reason,
        )
      ) {
        notOffered.push(n);
      }
    }
  }
  const priority = s.orders
    .filter((o) => o.priority === "priority")
    .map((o) => o.id);
  return options.length
    ? compareOptions(orderId, minute, options, considered, notOffered, priority)
    : null;
}

/** Options for every order that will miss its deadline. */
export function recoveryFor(
  s: NetworkSnapshot,
  minute: number,
  ctx: RecoveryContext,
): RecoveryComparison[] {
  return orderImpacts(s)
    .filter((i) => i.status === "threatened")
    .map((i) => orderRecovery(s, i.orderId, minute, ctx))
    .filter((c): c is RecoveryComparison => c !== null);
}
