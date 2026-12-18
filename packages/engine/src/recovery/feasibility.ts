import {
  HORIZON_MINUTE,
  type Approval,
  type NetworkSnapshot,
  type NewShipment,
  type OptionArrival,
  type RateCard,
  type RecoveryOption,
  type Rejection,
  type StockMove,
  type Strategy,
  type WarehouseOps,
} from "../../../contracts/src/index";
import { routeTimeline } from "../movement";
import { penalty } from "./cost";
import { tripMates } from "./trip";

/**
 * Whether a plan can be carried out, with reasons a dispatcher can read.
 * Pure: everything is judged from the snapshot and the plan's start minute.
 */

/** Roads with a closure that has not ended by `fromMinute`, and when each reopens. */
export function closedRoads(
  s: NetworkSnapshot,
  fromMinute: number,
): Map<string, number> {
  const out = new Map<string, number>();
  for (const d of s.disruptions) {
    if (d.effect.type !== "closure" || d.endMinute <= fromMinute) continue;
    for (const id of d.edgeIds) {
      out.set(id, Math.max(out.get(id) ?? 0, d.endMinute));
    }
  }
  return out;
}

const roadName = (s: NetworkSnapshot, id: string) =>
  s.roads.edges.find((e) => e.id === id)?.name ?? id;

/**
 * What closes a road from a minute on, in words for a sentence: "fog has",
 * "a pile-up has" or "fog and a pile-up have".
 */
export function closedBy(
  s: NetworkSnapshot,
  edgeId: string,
  fromMinute: number,
): string {
  const kinds = new Set(
    s.disruptions
      .filter(
        (d) =>
          d.effect.type === "closure" &&
          d.endMinute > fromMinute &&
          d.edgeIds.includes(edgeId),
      )
      .map((d) => d.kind),
  );
  const fog = kinds.has("fog");
  const pileUp = kinds.has("accident");
  if (fog && pileUp) return "fog and a pile-up have";
  return pileUp ? "a pile-up has" : "fog has";
}

/**
 * A new route must not use a road that is closed, or announced to close,
 * at any time from the plan's start: only waiting may sit out a closure.
 */
export function routeRejections(
  s: NetworkSnapshot,
  route: readonly string[],
  fromMinute: number,
): Rejection[] {
  const closed = closedRoads(s, fromMinute);
  return route
    .filter((id) => closed.has(id))
    .map((id) => ({
      code: "road-closed" as const,
      message: `Uses ${roadName(s, id)}, which ${closedBy(s, id, fromMinute)} closed.`,
      untilMinute: closed.get(id)!,
    }));
}

/** A plan must deliver within the simulated day, the horizon every plan is compared over. */
export function horizonRejections(eta: number): Rejection[] {
  return eta > HORIZON_MINUTE
    ? [
        {
          code: "after-horizon",
          message: "Would not arrive before the simulated day ends.",
        },
      ]
    : [];
}

const placeName = (s: NetworkSnapshot, id: string) =>
  s.locations.find((l) => l.id === id)?.name ?? id;
const skuName = (s: NetworkSnapshot, id: string) =>
  s.skus.find((k) => k.id === id)?.name.toLowerCase() ?? id;
const vehicleName = (s: NetworkSnapshot, id: string) =>
  s.vehicles.find((v) => v.id === id)?.name ?? id;

/**
 * Every stock move must find enough units in the state it takes them from.
 * Moves out of "in-transit" happen on arrival and are checked as storage.
 */
export function stockRejections(
  s: NetworkSnapshot,
  moves: readonly StockMove[],
): Rejection[] {
  const out: Rejection[] = [];
  const need = new Map<string, number>();
  for (const m of moves) {
    if (m.from === "in-transit") continue;
    const key = `${m.warehouseId}/${m.skuId}/${m.from}`;
    need.set(key, (need.get(key) ?? 0) + m.units);
  }
  for (const [key, units] of need) {
    const [warehouseId, skuId, state] = key.split("/") as [
      string,
      string,
      "available" | "reserved" | "stored",
    ];
    const row = s.stock.find(
      (r) => r.warehouseId === warehouseId && r.skuId === skuId,
    );
    const place = placeName(s, warehouseId);
    if (!row) {
      out.push({
        code: "sku-mismatch",
        message: `${place} does not stock ${skuName(s, skuId)}.`,
      });
      continue;
    }
    const have = row[state];
    if (have < units) {
      // Reserved units belong to other orders: a plan never takes them.
      const held =
        state === "available" && row.reserved > 0
          ? ` (${row.reserved} reserved for other orders)`
          : "";
      out.push({
        code: "stock-short",
        message: `${place} has ${have} cartons ${state}${held}; the plan needs ${units}.`,
      });
    }
  }
  return out;
}

/** Units at a warehouse now, plus every undelivered shipment heading there. */
export function unitsAtSite(s: NetworkSnapshot, warehouseId: string): number {
  const held = s.stock
    .filter((r) => r.warehouseId === warehouseId)
    .reduce((n, r) => n + r.available + r.reserved + r.stored, 0);
  const incoming = s.shipments
    .filter((x) => x.destinationId === warehouseId && x.status !== "delivered")
    .reduce((n, x) => n + x.quantity, 0);
  return held + incoming;
}

/** Whole minutes to handle units at a per-unit rate in seconds, rounded up. */
export function handlingMinutes(units: number, secondsPerUnit: number): number {
  return Math.ceil((units * secondsPerUnit) / 60);
}

/**
 * Can a warehouse take a diverted load: a warehouse that holds this storage
 * class, with room for it, able to finish unloading within its receiving
 * hours? The units already there and everything heading there count.
 */
export function storageRejections(
  s: NetworkSnapshot,
  ops: WarehouseOps | undefined,
  load: { warehouseId: string; skuId: string; units: number },
  arriveMinute: number,
): Rejection[] {
  const w = s.warehouses.find((r) => r.locationId === load.warehouseId);
  const place = placeName(s, load.warehouseId);
  if (!w) {
    return [{ code: "invalid", message: `${place} is not a warehouse.` }];
  }
  const out: Rejection[] = [];
  const sku = s.skus.find((k) => k.id === load.skuId);
  if (sku && !w.storageClasses.includes(sku.storageClass)) {
    out.push({
      code: "storage-class",
      message: `${place} cannot hold ${sku.storageClass} goods.`,
    });
  }
  const room = w.capacityUnits - unitsAtSite(s, load.warehouseId);
  if (load.units > room) {
    out.push({
      code: "capacity",
      message: `${place} has room for ${Math.max(0, room)} more cartons; the load is ${load.units}.`,
    });
  }
  const unload = handlingMinutes(
    load.units,
    ops?.unloadSecondsPerUnit.value ?? 0,
  );
  const start = Math.max(arriveMinute, w.receivingOpenMinute);
  if (start + unload > w.receivingCloseMinute) {
    out.push({
      code: "closed-hours",
      message: `${place} stops receiving for the day before the load could be unloaded.`,
    });
  }
  return out;
}

/** May this warehouse fulfil the order with its own units? */
export function substitutionRejections(
  s: NetworkSnapshot,
  orderId: string | undefined,
  warehouseId: string,
  skuId: string,
): Rejection[] {
  const out: Rejection[] = [];
  const order = s.orders.find((o) => o.id === orderId);
  const place = placeName(s, warehouseId);
  if (!order) {
    return [{ code: "invalid", message: `Order ${orderId} does not exist.` }];
  }
  if (order.skuId !== skuId) {
    out.push({
      code: "sku-mismatch",
      message: `The order needs ${skuName(s, order.skuId)}, not ${skuName(s, skuId)}.`,
    });
  }
  if (!s.skus.find((k) => k.id === order.skuId)?.interchangeable) {
    out.push({
      code: "not-substitutable",
      message: `The order needs the exact cartons it was sent; ${skuName(s, order.skuId)} cannot come from another warehouse.`,
    });
  }
  const w = s.warehouses.find((r) => r.locationId === warehouseId);
  if (!w) {
    out.push({ code: "invalid", message: `${place} is not a warehouse.` });
  } else if (!w.allowsSubstitution) {
    out.push({
      code: "not-substitutable",
      message: `${place} may not fulfil other sites' orders.`,
    });
  }
  return out;
}

/** A vehicle free at the origin that can carry the load. */
export function vehicleRejections(
  s: NetworkSnapshot,
  vehicleId: string,
  originId: string,
  skuId: string,
  units: number,
): Rejection[] {
  const v = s.vehicles.find((r) => r.id === vehicleId);
  const place = placeName(s, originId);
  if (!v) {
    return [{ code: "no-vehicle", message: `${place} has no truck free.` }];
  }
  const out: Rejection[] = [];
  const busy = s.shipments.some(
    (x) => x.vehicleId === v.id && x.status !== "delivered",
  );
  if (v.locationId !== originId || v.status !== "idle" || busy) {
    out.push({
      code: "no-vehicle",
      message: `${v.name} is not free at ${place}.`,
    });
  }
  const sku = s.skus.find((k) => k.id === skuId);
  if (sku && !v.storageClasses.includes(sku.storageClass)) {
    out.push({
      code: "storage-class",
      message: `${v.name} cannot carry ${sku.storageClass} goods.`,
    });
  }
  if (
    sku &&
    (units * sku.unitWeightGrams > v.capacityGrams ||
      units * sku.unitVolumeLitres > v.capacityLitres)
  ) {
    out.push({
      code: "capacity",
      message: `${v.name} cannot carry ${units} cartons.`,
    });
  }
  return out;
}

/** Loading for a dispatch must start and finish within the warehouse's hours. */
export function dispatchRejections(
  s: NetworkSnapshot,
  ops: WarehouseOps | undefined,
  warehouseId: string,
  units: number,
  departMinute: number,
): Rejection[] {
  const w = s.warehouses.find((r) => r.locationId === warehouseId);
  if (!w) return [];
  const load = handlingMinutes(units, ops?.loadSecondsPerUnit.value ?? 0);
  return departMinute - load < w.receivingOpenMinute ||
    departMinute > w.receivingCloseMinute
    ? [
        {
          code: "closed-hours",
          message: `${placeName(s, warehouseId)} is closed when the load would be picked and loaded.`,
        },
      ]
    : [];
}

/** A plan's changes and arrivals: what feasibility is judged on. */
export interface PlanChanges {
  strategy: Strategy;
  changes: RecoveryOption["changes"];
  arrivals: RecoveryOption["arrivals"];
  /**
   * The orders the plan recovers. Any other order in `arrivals` is one the
   * plan only passes by (a passing truck's own load), and must not be made
   * late without approval. Absent: every arrival is an order it recovers.
   */
  orderIds?: readonly string[];
}

const isHub = (s: NetworkSnapshot, id: string) =>
  s.locations.find((l) => l.id === id)?.kind === "hub";

const nodeLabel = (s: NetworkSnapshot, id: string) =>
  s.locations.find((l) => l.id === id)?.name ??
  s.roads.junctions.find((j) => j.id === id)?.name ??
  id;

/** The node where route[index] starts, walking from `from`. */
function nodeAt(
  s: NetworkSnapshot,
  from: string,
  route: readonly string[],
  index: number,
): string | null {
  const edges = new Map(s.roads.edges.map((e) => [e.id, e]));
  let at = from;
  for (let i = 0; i < index; i++) {
    const e = edges.get(route[i]!);
    if (!e) return null;
    at = e.from === at ? e.to : e.to === at ? e.from : "";
    if (!at) return null;
  }
  return at;
}

/**
 * A relief trip collecting a broken-down truck's load: the truck that
 * collects must be free at its warehouse and able to carry the load, the
 * load must end where the relief trip stops for it, and that must be where
 * its truck has broken down (or a hub). A load brought back to a warehouse
 * must have room there within its receiving hours.
 */
export function collectRejections(
  s: NetworkSnapshot,
  plan: PlanChanges,
  n: NewShipment & { collect: NonNullable<NewShipment["collect"]> },
  ops?: WarehouseOps,
): Rejection[] {
  const out: Rejection[] = [];
  out.push(
    ...vehicleRejections(s, n.vehicleId, n.originId, n.skuId, n.quantity),
  );
  const site = nodeAt(s, n.originId, n.route, n.collect.edgeIndex);
  const from = s.shipments.find((x) => x.id === n.collect.shipmentId);
  const leg = plan.changes.reroutes.find(
    (r) => r.shipmentId === n.collect.shipmentId,
  );
  if (!from || from.status === "delivered" || !site) {
    return [
      ...out,
      {
        code: "no-handover",
        message: "The load to collect is no longer on its truck.",
      },
    ];
  }
  const truck = vehicleName(s, from.vehicleId);
  if ((leg?.destinationId ?? from.destinationId) !== site) {
    out.push({
      code: "no-handover",
      message: `${truck}'s load does not stop at ${nodeLabel(s, site)}.`,
    });
  }
  if (from.quantity !== n.quantity || from.skuId !== n.skuId) {
    out.push({
      code: "invalid",
      message: `The whole of ${truck}'s load must be collected.`,
    });
  }
  const broken = s.disruptions.some(
    (d) =>
      d.kind === "breakdown" &&
      d.vehicleId === from.vehicleId &&
      d.nodeId === site &&
      d.endMinute > n.departMinute,
  );
  if (!broken && !isHub(s, site)) {
    out.push({
      code: "no-handover",
      message: `${truck} has not broken down at ${nodeLabel(s, site)}, so its load is not moved to another truck there.`,
    });
  }
  if (s.warehouses.some((w) => w.locationId === n.destinationId)) {
    let arrive = n.departMinute;
    try {
      arrive = routeTimeline(s, {
        id: "collect-check",
        vehicleId: n.vehicleId,
        route: n.route,
        originId: n.originId,
        destinationId: n.destinationId,
        departMinute: n.departMinute,
        notBefore: [
          {
            edgeIndex: n.collect.edgeIndex,
            minute: n.departMinute + n.collect.minutes,
          },
        ],
      }).arriveMinute;
    } catch {
      out.push({
        code: "no-route",
        message: "The new route is not a road path.",
      });
    }
    out.push(
      ...storageRejections(
        s,
        ops,
        { warehouseId: n.destinationId, skuId: n.skuId, units: n.quantity },
        arrive,
      ),
    );
  }
  return out;
}

/** A customer's name for an order, for messages. */
const orderCustomer = (s: NetworkSnapshot, orderId: string) => {
  const order = s.orders.find((o) => o.id === orderId);
  return order ? placeName(s, order.customerId) : orderId;
};

/**
 * A load handed over at a hub to a truck already on its way: the hub must be
 * an authorised handover point (a hub, never a roadside junction or a
 * customer's gate), the load must be going there under this plan, and the
 * passing truck's new trip must stop there and then drive exactly the roads
 * the load rides on. The truck must carry the class of goods and, on the
 * part of the trip with both loads aboard, their weight and volume.
 */
export function handoffRejections(
  s: NetworkSnapshot,
  plan: PlanChanges,
  n: NewShipment & { handoff: NonNullable<NewShipment["handoff"]> },
): Rejection[] {
  const out: Rejection[] = [];
  const hub = placeName(s, n.originId);
  if (!isHub(s, n.originId)) {
    out.push({
      code: "no-handover",
      message: `${hub} is not a hub where loads may be handed over.`,
    });
  }
  const from = s.shipments.find((x) => x.id === n.handoff.fromShipmentId);
  const fromRoute = plan.changes.reroutes.find(
    (r) => r.shipmentId === n.handoff.fromShipmentId,
  );
  if (!from || from.status === "delivered") {
    out.push({
      code: "no-handover",
      message: "The load to hand over has already been delivered.",
    });
  } else {
    if ((fromRoute?.destinationId ?? from.destinationId) !== n.originId) {
      out.push({
        code: "no-handover",
        message: `${vehicleName(s, from.vehicleId)}'s load does not go to ${hub}.`,
      });
    }
    if (from.quantity !== n.quantity || from.skuId !== n.skuId) {
      out.push({
        code: "invalid",
        message: `The whole of ${vehicleName(s, from.vehicleId)}'s load must be handed over.`,
      });
    }
  }
  const carrier = s.shipments.find((x) => x.id === n.handoff.carrierShipmentId);
  const truck = vehicleName(s, n.vehicleId);
  if (
    !carrier ||
    carrier.status === "delivered" ||
    carrier.vehicleId !== n.vehicleId
  ) {
    out.push({
      code: "no-vehicle",
      message: `${truck} is no longer on that trip.`,
    });
    return out;
  }
  const stop = plan.changes.reroutes.find((r) => r.shipmentId === carrier.id);
  const h = stop?.handover;
  if (
    !stop ||
    !h ||
    h.hubId !== n.originId ||
    h.fromShipmentId !== n.handoff.fromShipmentId ||
    stop.route.slice(h.edgeIndex, h.edgeIndex + n.route.length).join(",") !==
      n.route.join(",")
  ) {
    out.push({
      code: "no-handover",
      message: `${truck}'s trip does not stop at ${hub} for the load.`,
    });
  }
  const v = s.vehicles.find((r) => r.id === n.vehicleId);
  const sku = s.skus.find((k) => k.id === n.skuId);
  const own = s.skus.find((k) => k.id === carrier.skuId);
  if (v && sku) {
    if (!v.storageClasses.includes(sku.storageClass)) {
      out.push({
        code: "storage-class",
        message: `${truck} cannot carry ${sku.storageClass} goods.`,
      });
    }
    const grams =
      n.quantity * sku.unitWeightGrams +
      carrier.quantity * (own?.unitWeightGrams ?? 0);
    const litres =
      n.quantity * sku.unitVolumeLitres +
      carrier.quantity * (own?.unitVolumeLitres ?? 0);
    if (grams > v.capacityGrams || litres > v.capacityLitres) {
      out.push({
        code: "capacity",
        message: `${truck} would carry ${grams / 1000} kg and ${litres} litres from ${hub} to ${placeName(s, n.destinationId)}; it takes ${v.capacityGrams / 1000} kg and ${v.capacityLitres} litres.`,
      });
    }
  }
  return out;
}

/**
 * Every order a plan sends new shipments to must still arrive in full, and
 * in one delivery unless the order may be split. Delivered units and
 * shipments the plan leaves alone count; diverted ones do not.
 */
export function orderRejections(
  s: NetworkSnapshot,
  plan: PlanChanges,
): Rejection[] {
  const out: Rejection[] = [];
  const diverted = new Set(
    plan.changes.reroutes
      .filter((r) => r.destinationId !== undefined)
      .map((r) => r.shipmentId),
  );
  const orderIds = [
    ...new Set(
      plan.changes.newShipments.flatMap((n) =>
        n.orderId === undefined ? [] : [n.orderId],
      ),
    ),
  ];
  for (const orderId of orderIds) {
    const order = s.orders.find((o) => o.id === orderId);
    if (!order) continue;
    const kept = s.shipments.filter(
      (x) => x.orderId === orderId && !diverted.has(x.id),
    );
    const added = plan.changes.newShipments.filter(
      (n) => n.orderId === orderId,
    );
    const units = [...kept, ...added].reduce((n, x) => n + x.quantity, 0);
    if (units < order.quantity) {
      out.push({
        code: "incomplete",
        message: `The plan delivers ${units} of the ${order.quantity} cartons ordered; the order must arrive in full.`,
      });
    } else if (units > order.quantity) {
      out.push({
        code: "invalid",
        message: `The plan would deliver ${units} cartons for an order of ${order.quantity}.`,
      });
    }
    if (!order.divisible && kept.length + added.length > 1) {
      out.push({
        code: "not-divisible",
        message: `${placeName(s, order.customerId)}'s order must arrive in one delivery; it cannot be split.`,
      });
    }
  }
  return out;
}

/** Arrivals of orders the plan does not recover that it makes later and past their deadline. */
function madeLate(
  s: NetworkSnapshot,
  plan: PlanChanges,
): { arrival: OptionArrival; hard: boolean; rate: number }[] {
  if (!plan.orderIds) return [];
  const own = new Set(plan.orderIds);
  return plan.arrivals.flatMap((a) => {
    const order = s.orders.find((o) => o.id === a.orderId);
    if (own.has(a.orderId) || !order) return [];
    if (a.minutesLate <= a.plannedMinutesLate) return [];
    return [
      {
        arrival: a,
        hard: order.deadlineType === "hard",
        rate: order.latePenaltyPaisePerHour,
      },
    ];
  });
}

/** A plan may never make another order with a hard deadline late. */
export function deadlineRejections(
  s: NetworkSnapshot,
  plan: PlanChanges,
): Rejection[] {
  return madeLate(s, plan)
    .filter((l) => l.hard)
    .map(({ arrival: a }) => ({
      code: "deadline" as const,
      message: `${orderCustomer(s, a.orderId)}'s order has a hard deadline; this plan would make it ${a.minutesLate} min late.`,
    }));
}

/**
 * Another order with a soft deadline that the plan makes late: allowed, but
 * only with the dispatcher's explicit approval, and with its penalty counted.
 */
export function deadlineApprovals(
  s: NetworkSnapshot,
  card: RateCard,
  plan: PlanChanges,
): Approval[] {
  return madeLate(s, plan)
    .filter((l) => !l.hard)
    .map(({ arrival: a, rate }) => {
      const paise =
        penalty(card, rate, a.minutesLate) -
        penalty(card, rate, a.plannedMinutesLate);
      return {
        code: "soft-deadline" as const,
        orderId: a.orderId,
        minutesLate: a.minutesLate,
        addedMinutes: a.minutesLate - a.plannedMinutesLate,
        penaltyPaise: paise,
        message: `${orderCustomer(s, a.orderId)}'s order would arrive ${a.minutesLate} min late. Its deadline is soft, so this plan needs your explicit approval.`,
      };
    });
}

/**
 * All the reasons a plan cannot be carried out on this snapshot; empty when
 * it can. Everything is worked out again from the plan's changes, so the same
 * check tells whether a plan made earlier still holds.
 */
export function rejectionsFor(
  s: NetworkSnapshot,
  plan: PlanChanges,
  ops?: WarehouseOps,
): Rejection[] {
  const out: Rejection[] = [];
  // A truck moves as one: every load on a rerouted trip must get the same
  // roads and destination, or the plan would split the truck.
  for (const r of plan.changes.reroutes) {
    const x = s.shipments.find((sh) => sh.id === r.shipmentId);
    if (!x) continue;
    const apart = tripMates(s, x).filter((y) => {
      const m = plan.changes.reroutes.find((o) => o.shipmentId === y.id);
      return (
        !m ||
        m.route.join(",") !== r.route.join(",") ||
        m.destinationId !== r.destinationId ||
        m.fromNodeId !== r.fromNodeId
      );
    });
    if (apart.length) {
      out.push({
        code: "invalid",
        message: `${vehicleName(s, r.vehicleId)} also carries other orders' loads on this trip; a plan must move them together.`,
      });
    }
  }
  for (const r of plan.changes.reroutes) {
    // Waiting keeps to the planned roads and holds until a closure lifts.
    if (plan.strategy !== "wait") {
      out.push(...routeRejections(s, r.route, r.fromMinute));
    }
    if (r.destinationId === undefined) continue;
    // A load collected from a broken-down truck is checked with the relief
    // trip that collects it.
    if (
      plan.changes.newShipments.some(
        (n) => n.collect?.shipmentId === r.shipmentId,
      )
    ) {
      continue;
    }
    // A load taken to a hub is handed over there; the shipment that takes it
    // on is checked with the new shipments.
    if (isHub(s, r.destinationId)) {
      if (
        !plan.changes.newShipments.some(
          (n) => n.handoff?.fromShipmentId === r.shipmentId,
        )
      ) {
        out.push({
          code: "no-handover",
          message: `Nothing takes the load on from ${placeName(s, r.destinationId)}.`,
        });
      }
      continue;
    }
    const x = s.shipments.find((sh) => sh.id === r.shipmentId);
    if (!x || x.status === "delivered") {
      out.push({
        code: "invalid",
        message: `${vehicleName(s, r.vehicleId)} no longer carries this load.`,
      });
      continue;
    }
    let arrive: number;
    try {
      arrive = routeTimeline(s, {
        id: x.id,
        vehicleId: x.vehicleId,
        route: r.route,
        originId: r.fromNodeId,
        destinationId: r.destinationId,
        departMinute: r.fromMinute,
      }).arriveMinute;
    } catch {
      out.push({
        code: "no-route",
        message: "The new route is not a road path.",
      });
      continue;
    }
    out.push(
      ...storageRejections(
        s,
        ops,
        { warehouseId: r.destinationId, skuId: x.skuId, units: x.quantity },
        arrive,
      ),
    );
  }
  for (const x of plan.changes.newShipments) {
    out.push(...routeRejections(s, x.route, x.departMinute));
    if (x.handoff) {
      out.push(...handoffRejections(s, plan, { ...x, handoff: x.handoff }));
      continue;
    }
    if (x.collect) {
      out.push(
        ...collectRejections(s, plan, { ...x, collect: x.collect }, ops),
      );
      continue;
    }
    out.push(...substitutionRejections(s, x.orderId, x.originId, x.skuId));
    out.push(
      ...vehicleRejections(s, x.vehicleId, x.originId, x.skuId, x.quantity),
    );
    out.push(
      ...dispatchRejections(s, ops, x.originId, x.quantity, x.departMinute),
    );
  }
  out.push(...stockRejections(s, plan.changes.stockMoves));
  out.push(...orderRejections(s, plan));
  out.push(...deadlineRejections(s, plan));
  for (const a of plan.arrivals) out.push(...horizonRejections(a.eta));
  // One reason once, however many checks found it.
  return out.filter(
    (r, i) =>
      out.findIndex((o) => o.code === r.code && o.message === r.message) === i,
  );
}
