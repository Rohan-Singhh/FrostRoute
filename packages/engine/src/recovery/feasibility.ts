import {
  HORIZON_MINUTE,
  type NetworkSnapshot,
  type RecoveryOption,
  type Rejection,
  type StockMove,
  type Strategy,
  type WarehouseOps,
} from "../../../contracts/src/index";
import { routeTimeline } from "../movement";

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
      message: `Uses ${roadName(s, id)}, which fog has closed.`,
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
        message: `${place} has ${have} units ${state}${held}; the plan needs ${units}.`,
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
      message: `${place} has room for ${Math.max(0, room)} more units; the load is ${load.units}.`,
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
      message: `The order needs the exact units it was sent; ${skuName(s, order.skuId)} cannot come from another warehouse.`,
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
      message: `${v.name} cannot carry ${units} units.`,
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
  for (const r of plan.changes.reroutes) {
    // Waiting keeps to the planned roads and holds until a closure lifts.
    if (plan.strategy !== "wait") {
      out.push(...routeRejections(s, r.route, r.fromMinute));
    }
    if (r.destinationId === undefined) continue;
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
    out.push(...substitutionRejections(s, x.orderId, x.originId, x.skuId));
    out.push(
      ...vehicleRejections(s, x.vehicleId, x.originId, x.skuId, x.quantity),
    );
    out.push(
      ...dispatchRejections(s, ops, x.originId, x.quantity, x.departMinute),
    );
  }
  out.push(...stockRejections(s, plan.changes.stockMoves));
  for (const a of plan.arrivals) out.push(...horizonRejections(a.eta));
  // One reason once, however many checks found it.
  return out.filter(
    (r, i) =>
      out.findIndex((o) => o.code === r.code && o.message === r.message) === i,
  );
}
