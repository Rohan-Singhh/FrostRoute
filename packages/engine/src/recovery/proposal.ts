import {
  MAX_PLANS_PER_ORDER,
  type NetworkSnapshot,
  type OrderPlans,
  type PenaltyOverride,
  type PlanPreview,
  type PlanStop,
  type RecoveryComparison,
  type RecoveryOption,
  type WarehouseOps,
} from "../../../contracts/src/index";
import { previewPlan } from "./apply";
import { recoveryFor, type RecoveryContext } from "./options";
import {
  baselineOf,
  baselineSavings,
  compareOptions,
  dispatchReview,
} from "./rank";
import { nodeName } from "./trip";

/**
 * A dispatcher's decision, worked out from one frozen snapshot: for every
 * order at risk, the ranked plans (at most MAX_PLANS_PER_ORDER), the waiting
 * baseline and what each plan saves against it, the stops each plan changes,
 * the stock each possible plan would move, and, when nothing is possible,
 * the constraints for a dispatcher to review. Pure: the same snapshot,
 * minute, rates and penalties always give the same result.
 */

/**
 * The snapshot with what-if late penalties in place of the orders' own.
 * Returns a copy; the input is never changed.
 */
export function withPenalties(
  s: NetworkSnapshot,
  penalties: readonly PenaltyOverride[],
): NetworkSnapshot {
  if (!penalties.length) return s;
  const rate = new Map(penalties.map((p) => [p.orderId, p.paisePerHour]));
  return {
    ...s,
    orders: s.orders.map((o) =>
      rate.has(o.id) ? { ...o, latePenaltyPaisePerHour: rate.get(o.id)! } : o,
    ),
  };
}

/** The nodes a route passes between its start and its last road's end. */
function viaNodes(
  s: NetworkSnapshot,
  fromNodeId: string,
  route: readonly string[],
): string[] {
  const edges = new Map(s.roads.edges.map((e) => [e.id, e]));
  const via: string[] = [];
  let at = fromNodeId;
  for (const id of route) {
    const e = edges.get(id);
    if (!e) break;
    at = e.from === at ? e.to : e.from;
    via.push(at);
  }
  return via.slice(0, -1);
}

/** Every place where a plan changes what a truck does, in the plan's order. */
export function planStops(
  s: NetworkSnapshot,
  option: RecoveryOption,
): PlanStop[] {
  const stops: PlanStop[] = [];
  const hubs = new Set(
    s.locations.filter((l) => l.kind === "hub").map((l) => l.id),
  );
  const units = (shipmentId: string) =>
    s.shipments.find((x) => x.id === shipmentId)?.quantity ?? 0;
  const collected = new Set(
    option.changes.newShipments.flatMap((n) =>
      n.collect ? [n.collect.shipmentId] : [],
    ),
  );
  for (const r of option.changes.reroutes) {
    const x = s.shipments.find((sh) => sh.id === r.shipmentId);
    if (collected.has(r.shipmentId) && r.destinationId !== undefined) {
      stops.push({
        vehicleId: r.vehicleId,
        nodeId: r.destinationId,
        action: "stranded",
        units: units(r.shipmentId),
      });
    } else if (r.destinationId !== undefined) {
      stops.push({
        vehicleId: r.vehicleId,
        nodeId: r.destinationId,
        action: hubs.has(r.destinationId) ? "hand-over" : "store",
        units: units(r.shipmentId),
        ...(x && x.destinationId !== r.destinationId
          ? { insteadOfId: x.destinationId }
          : {}),
      });
    } else if (r.handover) {
      stops.push({
        vehicleId: r.vehicleId,
        nodeId: r.handover.hubId,
        action: "collect",
        units: units(r.handover.fromShipmentId),
      });
    } else {
      // Loads sharing a truck take the new route together: one stop.
      const same = stops.find(
        (p) =>
          p.vehicleId === r.vehicleId &&
          p.nodeId === r.fromNodeId &&
          p.action === "new-route",
      );
      if (same) {
        same.units += units(r.shipmentId);
        continue;
      }
      stops.push({
        vehicleId: r.vehicleId,
        nodeId: r.fromNodeId,
        action: "new-route",
        units: units(r.shipmentId),
        via: viaNodes(s, r.fromNodeId, r.route),
      });
    }
  }
  for (const n of option.changes.newShipments) {
    if (n.collect) {
      const site = viaNodes(
        s,
        n.originId,
        n.route.slice(0, n.collect.edgeIndex + 1),
      );
      const at = n.collect.edgeIndex === 0 ? n.originId : site[site.length - 1];
      stops.push({
        vehicleId: n.vehicleId,
        nodeId: n.originId,
        action: "set-off",
        units: 0,
      });
      stops.push({
        vehicleId: n.vehicleId,
        nodeId: at ?? n.originId,
        action: "collect",
        units: n.quantity,
      });
      stops.push({
        vehicleId: n.vehicleId,
        nodeId: n.destinationId,
        action: n.orderId === undefined ? "return" : "deliver",
        units: n.quantity,
      });
      continue;
    }
    if (!n.handoff) {
      stops.push({
        vehicleId: n.vehicleId,
        nodeId: n.originId,
        action: "load",
        units: n.quantity,
      });
    }
    stops.push({
      vehicleId: n.vehicleId,
      nodeId: n.destinationId,
      action: "deliver",
      units: n.quantity,
    });
  }
  return stops;
}

/** "100 cartons for City hospital, Lucknow". */
function orderLabel(s: NetworkSnapshot, orderId: string): string {
  const o = s.orders.find((x) => x.id === orderId);
  return o ? `${o.quantity} cartons for ${nodeName(s, o.customerId)}` : orderId;
}

/** The plans for one order, bounded, with baseline, stops, previews and review. */
export function orderPlans(
  s: NetworkSnapshot,
  full: RecoveryComparison,
  ops?: WarehouseOps,
): OrderPlans {
  const priority = s.orders
    .filter((o) => o.priority === "priority")
    .map((o) => o.id);
  const omitted = Math.max(0, full.options.length - MAX_PLANS_PER_ORDER);
  // Options arrive ranked, so the ones left out are the lowest.
  const comparison = omitted
    ? compareOptions(
        full.orderId,
        full.minute,
        full.options.slice(0, MAX_PLANS_PER_ORDER),
        full.routesConsidered,
        full.notOffered,
        priority,
      )
    : full;
  const previews: PlanPreview[] = [];
  for (const o of comparison.options) {
    if (!o.feasible) continue;
    const p = previewPlan(s, o, comparison.minute, ops);
    if (p.ok) previews.push(p.preview);
  }
  return {
    comparison,
    baselineId: baselineOf(comparison)?.id ?? null,
    againstBaseline: baselineSavings(comparison),
    review: dispatchReview(
      comparison,
      `the order of ${orderLabel(s, comparison.orderId)}`,
    ),
    previews,
    stops: comparison.options.map((o) => ({
      optionId: o.id,
      stops: planStops(s, o),
    })),
    omitted,
  };
}

/**
 * Every plan for every order at risk at a minute, from one snapshot, with
 * optional what-if penalties. `evaluated` counts every plan priced, ruled-out
 * ones and any left out by the bound included.
 */
export function planSet(
  s: NetworkSnapshot,
  minute: number,
  ctx: RecoveryContext,
  penalties: readonly PenaltyOverride[] = [],
): { evaluated: number; orders: OrderPlans[] } {
  const priced = withPenalties(s, penalties);
  const comparisons = recoveryFor(priced, minute, ctx);
  return {
    evaluated: comparisons.reduce((n, c) => n + c.options.length, 0),
    orders: comparisons.map((c) => orderPlans(priced, c, ctx.ops)),
  };
}
