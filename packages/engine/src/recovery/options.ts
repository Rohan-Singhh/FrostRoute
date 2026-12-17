import type {
  NetworkSnapshot,
  OptionArrival,
  RateCard,
  RecoveryComparison,
  RecoveryOption,
  RoadStretches,
} from "../../../contracts/src/index";
import { routeTimeline } from "../movement";
import { orderImpacts } from "../disruption";
import {
  NO_CHANGE,
  compareOptions,
  priceQuantities,
  tollDelta,
  totalOf,
  type PlanQuantities,
} from "./cost";
import { rejectionsFor } from "./feasibility";
import { routeMetres, tripStart, type RoutePlan, type TripStart } from "./trip";
import { waitPlan } from "./strategies/wait";
import { detourPlans } from "./strategies/detour";

/**
 * Costed recovery options for orders at risk. Pure: the same snapshot,
 * minute and rates always give the same options in the same order.
 */

export interface RecoveryContext {
  rates: RateCard;
  /** Named stretches of each road, for tolls. Without them tolls are unknown. */
  stretches?: RoadStretches;
}

/** Detours kept per shipment: the cheapest feasible ones. */
export const MAX_DETOURS = 3;

/** A plan before pricing: what it changes and the quantities it costs. */
export type OptionDraft = Omit<
  RecoveryOption,
  "costs" | "totalPaise" | "partial" | "feasible" | "rejections"
> & { quantities: PlanQuantities };

/** Prices a plan and checks it can be carried out. Every strategy ends here. */
export function priceDraft(
  s: NetworkSnapshot,
  ctx: RecoveryContext,
  draft: OptionDraft,
): RecoveryOption {
  const { quantities, ...plan } = draft;
  const costs = priceQuantities(s, ctx.rates, quantities);
  const rejections = rejectionsFor(s, plan);
  return {
    ...plan,
    costs,
    ...totalOf(costs),
    feasible: rejections.length === 0,
    rejections,
  };
}

/**
 * An order's arrival if this shipment arrives at `eta`: the order arrives
 * with its last shipment, and its other shipments keep their current ETAs.
 */
export function orderArrival(
  s: NetworkSnapshot,
  start: TripStart,
  eta: number,
): OptionArrival {
  const x = start.shipment;
  const order = s.orders.find((o) => o.id === x.orderId)!;
  const others = s.shipments
    .filter((o) => o.orderId === order.id && o.id !== x.id)
    .map((o) => o.deliveredMinute ?? routeTimeline(s, o).arriveMinute);
  const rest = Math.max(0, ...others);
  const arrives = Math.max(eta, rest);
  const planned = Math.max(start.baselineEta, rest);
  return {
    orderId: order.id,
    plannedEta: planned,
    eta: arrives,
    minutesLate: Math.max(0, arrives - order.deadlineMinute),
    plannedMinutesLate: Math.max(0, planned - order.deadlineMinute),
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
  const waitingMinutes = Math.round(
    plan.timeline.holds.reduce(
      (sum, h) => sum + h.endMinute - h.startMinute,
      0,
    ),
  );
  const arrival = orderArrival(s, start, eta);
  const unchanged = plan.route.join(",") === start.remaining.join(",");
  return priceDraft(s, ctx, {
    id: plan.id,
    strategy: plan.strategy,
    title: plan.title,
    orderIds: [arrival.orderId],
    changes: {
      reroutes: unchanged
        ? []
        : [
            {
              shipmentId: x.id,
              vehicleId: x.vehicleId,
              fromNodeId: start.nodeId,
              fromMinute: start.minute,
              route: plan.route,
            },
          ],
      newShipments: [],
      stockMoves: [],
    },
    arrivals: [arrival],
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
      drivingMinutes: eta - start.baselineEta - waitingMinutes,
      waitingMinutes,
      toll: tollDelta(ctx.rates, ctx.stretches, start.remaining, plan.route),
      late: [
        {
          orderId: arrival.orderId,
          minutesLate: arrival.minutesLate,
          plannedMinutesLate: arrival.plannedMinutesLate,
        },
      ],
    },
  });
}

/** Wait and the cheapest feasible detours for one shipment at a minute. */
export function shipmentOptions(
  s: NetworkSnapshot,
  shipmentId: string,
  minute: number,
  ctx: RecoveryContext,
): { options: RecoveryOption[]; routesConsidered: number } {
  const start = tripStart(s, shipmentId, minute);
  if (!start) return { options: [], routesConsidered: 0 };
  const wait = priceRoutePlan(s, ctx, start, waitPlan(s, start));
  const { plans } = detourPlans(s, start);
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
  return { options: [wait, ...detours], routesConsidered: plans.length };
}

/** Every option for an order's undelivered shipments, compared. Null when none can change. */
export function orderRecovery(
  s: NetworkSnapshot,
  orderId: string,
  minute: number,
  ctx: RecoveryContext,
): RecoveryComparison | null {
  const options: RecoveryOption[] = [];
  let considered = 0;
  for (const x of s.shipments) {
    if (x.orderId !== orderId || x.status === "delivered") continue;
    const found = shipmentOptions(s, x.id, minute, ctx);
    options.push(...found.options);
    considered += found.routesConsidered;
  }
  return options.length
    ? compareOptions(orderId, minute, options, considered)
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
