import type {
  NetworkSnapshot,
  StockMove,
  SupplyStep,
  WarehouseOps,
} from "../../../../contracts/src/index";
import { holdMinutes, routeTimeline, type Timeline } from "../../movement";
import { NO_CHANGE, tollOn } from "../cost";
import {
  closedRoads,
  handlingMinutes,
  storageRejections,
} from "../feasibility";
import type { OptionDraft, RecoveryContext } from "../options";
import { nodeName, orderArrival, routeMetres, type TripStart } from "../trip";
import { freeVehicle, routeBetween, storesByPreference } from "./substitute";

/**
 * Split fulfilment: when no single warehouse can supply the whole delayed
 * load, two warehouses each send part of it (for example 60 + 40 units) on
 * their own free trucks, and the delayed load is stored as in a
 * substitution.
 *
 * - Only for an order that may be split (divisible) and units that are
 *   interchangeable: unique or restricted goods are never substituted.
 * - At most two sources. Each must allow substitution, hold free (available,
 *   never reserved) units of the SKU and have a free truck parked there that
 *   can carry its share. The source with more free units sends as many as it
 *   can; the other sends the rest, or what it has: a pair that cannot make up
 *   the full quantity is shown, and ruled out, so the dispatcher sees why.
 * - The order arrives when the later of the two deliveries does.
 * - Costs as a substitution, with two replacement trips: the diverted truck
 *   pays for roads off its route only, each replacement truck's whole trip is
 *   extra, units are handled and stored at the store, both shares are loaded
 *   (dispatch handling), two vehicle trips, and both shares replenished.
 */

/** Most split options kept per shipment. */
export const MAX_SPLITS = 3;

/** Minutes driving and holding on a timeline, for roads the test accepts. */
function driven(
  s: NetworkSnapshot,
  t: Timeline,
  counts: (edgeId: string) => boolean,
) {
  let minutes = 0;
  for (const l of t.legs) {
    if (counts(l.edge.id)) minutes += l.endMinute - l.startMinute;
  }
  // A broken-down truck's repair wait is the same under every plan.
  const holding = holdMinutes(s, t.holds).charged;
  return { minutes, holding };
}

/** A warehouse that could send part of the order, with what it has free. */
interface Source {
  warehouseId: string;
  available: number;
  vehicleId: string;
}

/**
 * One split plan: `shares` units from each of two warehouses, the delayed
 * load stored at `storageId`. Null when a route is missing altogether.
 */
export function splitDraft(
  s: NetworkSnapshot,
  start: TripStart,
  minute: number,
  plan: {
    storageId: string;
    shares: { warehouseId: string; units: number; vehicleId: string }[];
  },
  ctx: RecoveryContext & { ops: WarehouseOps },
): OptionDraft | null {
  const x = start.shipment;
  const order = s.orders.find((o) => o.id === x.orderId);
  if (!order) return null;
  const ops = ctx.ops;
  const toStore = routeBetween(
    s,
    start.nodeId,
    plan.storageId,
    new Set(closedRoads(s, start.minute).keys()),
  );
  if (!toStore) return null;
  if (x.route.length - start.remaining.length + toStore.route.length === 0) {
    return null;
  }
  const storeTrip = routeTimeline(s, {
    id: x.id,
    vehicleId: x.vehicleId,
    route: toStore.route,
    originId: start.nodeId,
    destinationId: plan.storageId,
    departMinute: start.minute,
  });
  const storage = s.warehouses.find((w) => w.locationId === plan.storageId);
  const unloadMinutes = handlingMinutes(
    x.quantity,
    ops.unloadSecondsPerUnit.value,
  );

  const supplies: SupplyStep[] = [];
  const trips: Timeline[] = [];
  for (const share of plan.shares) {
    const w = s.warehouses.find((r) => r.locationId === share.warehouseId);
    if (!w) return null;
    const loadMinutes = handlingMinutes(
      share.units,
      ops.loadSecondsPerUnit.value,
    );
    const loadStart = Math.max(Math.ceil(minute), w.receivingOpenMinute);
    const departMinute = loadStart + loadMinutes;
    const to = routeBetween(
      s,
      share.warehouseId,
      order.customerId,
      new Set(closedRoads(s, departMinute).keys()),
    );
    if (!to) return null;
    const trip = routeTimeline(s, {
      id: x.id,
      route: to.route,
      originId: share.warehouseId,
      destinationId: order.customerId,
      departMinute,
    });
    trips.push(trip);
    supplies.push({
      warehouseId: share.warehouseId,
      vehicleId: share.vehicleId,
      units: share.units,
      loadStartMinute: loadStart,
      loadMinutes,
      departMinute,
      arriveMinute: trip.arriveMinute,
      route: to.route,
    });
  }
  const arrival = orderArrival(
    s,
    start,
    Math.max(...supplies.map((p) => p.arriveMinute)),
  );

  const planned = new Set(start.remaining);
  const offRoads = toStore.route.filter((id) => !planned.has(id));
  const store = driven(s, storeTrip, (id) => !planned.has(id));
  const runs = trips.map((t) => driven(s, t, () => true));
  const waitingMinutes = Math.round(
    store.holding + runs.reduce((n, r) => n + r.holding, 0),
  );
  const stockMoves: StockMove[] = [
    ...plan.shares.map((p) => ({
      warehouseId: p.warehouseId,
      skuId: x.skuId,
      units: p.units,
      from: "available" as const,
      to: "reserved" as const,
    })),
    {
      warehouseId: plan.storageId,
      skuId: x.skuId,
      units: x.quantity,
      from: "in-transit",
      to: "stored",
    },
  ];
  const warnings: string[] = [];
  const truck = s.vehicles.find((v) => v.id === x.vehicleId)?.name;
  if (storage && storeTrip.arriveMinute < storage.receivingOpenMinute) {
    warnings.push(
      `${truck ?? x.vehicleId} reaches ${nodeName(s, plan.storageId)} before it opens and waits to unload.`,
    );
  }
  const sent = plan.shares.reduce((n, p) => n + p.units, 0);
  const names = plan.shares.map(
    (p) => `${nodeName(s, p.warehouseId)} ${p.units}`,
  );

  return {
    id: `split:${x.id}:${plan.storageId}:${plan.shares.map((p) => p.warehouseId).join(":")}`,
    strategy: "split",
    title: `Split the order: ${names.join(" + ")} cartons; store the load at ${nodeName(s, plan.storageId)}`,
    orderIds: [order.id],
    changes: {
      reroutes: [
        {
          shipmentId: x.id,
          vehicleId: x.vehicleId,
          fromNodeId: start.nodeId,
          fromMinute: start.minute,
          route: toStore.route,
          destinationId: plan.storageId,
          receiveAs: "stored",
        },
      ],
      newShipments: supplies.map((p) => ({
        orderId: order.id,
        skuId: x.skuId,
        quantity: p.units,
        originId: p.warehouseId,
        destinationId: order.customerId,
        vehicleId: p.vehicleId!,
        route: p.route,
        departMinute: p.departMinute,
      })),
      stockMoves,
    },
    arrivals: [arrival],
    waitingMinutes,
    warnings,
    split: {
      storage: {
        warehouseId: plan.storageId,
        shipmentId: x.id,
        vehicleId: x.vehicleId,
        units: x.quantity,
        arriveMinute: storeTrip.arriveMinute,
        unloadStartMinute: Math.max(
          storeTrip.arriveMinute,
          storage?.receivingOpenMinute ?? 0,
        ),
        unloadMinutes,
        storedDays: ops.storageDays.value,
        disposition: ops.disposition.text,
      },
      supplies,
    },
    quantities: {
      ...NO_CHANGE,
      distance: [
        { vehicleId: x.vehicleId, metres: routeMetres(s, offRoads) },
        ...supplies.map((p) => ({
          vehicleId: p.vehicleId!,
          metres: routeMetres(s, p.route),
        })),
      ],
      drivingMinutes: Math.round(
        store.minutes + runs.reduce((n, r) => n + r.minutes, 0),
      ),
      waitingMinutes,
      toll: tollOn(ctx.rates, ctx.stretches, [
        offRoads,
        ...supplies.map((p) => p.route),
      ]),
      handledUnits: x.quantity,
      storedUnitDays: x.quantity * ops.storageDays.value,
      dispatchedUnits: sent,
      vehicleTrips: supplies.length,
      replenishedUnits: sent,
      late: [
        {
          orderId: arrival.orderId,
          minutesLate: arrival.minutesLate,
          plannedMinutesLate: arrival.plannedMinutesLate,
        },
      ],
    },
  };
}

/**
 * Every split of a delayed load across two warehouses, or, when none
 * applies, the reason in plain words. Call it only when no single warehouse
 * can supply the whole load.
 */
export function splitPlans(
  s: NetworkSnapshot,
  start: TripStart,
  minute: number,
  ctx: RecoveryContext & { ops: WarehouseOps },
): { drafts: OptionDraft[]; reason: string | null } {
  const x = start.shipment;
  if (x.status !== "in-transit" || x.orderId === undefined || x.handoff) {
    return { drafts: [], reason: null };
  }
  const order = s.orders.find((o) => o.id === x.orderId);
  if (!order || order.customerId !== x.destinationId) {
    return { drafts: [], reason: null };
  }
  const customer = nodeName(s, order.customerId);
  if (!order.divisible) {
    return {
      drafts: [],
      reason: `${customer}'s order must arrive in one delivery, so it is not split.`,
    };
  }
  if (!s.skus.find((k) => k.id === x.skuId)?.interchangeable) {
    return {
      drafts: [],
      reason:
        "The order needs the exact cartons it was sent, so no other warehouse can supply part of it.",
    };
  }
  const need = x.quantity;
  const sources: Source[] = s.warehouses
    .filter((w) => w.allowsSubstitution)
    .flatMap((w) => {
      const row = s.stock.find(
        (r) => r.warehouseId === w.locationId && r.skuId === x.skuId,
      );
      if (!row || row.available <= 0) return [];
      const vehicleId = freeVehicle(
        s,
        w.locationId,
        x.skuId,
        Math.min(row.available, need),
      );
      return vehicleId
        ? [{ warehouseId: w.locationId, available: row.available, vehicleId }]
        : [];
    })
    .sort(
      (a, b) =>
        b.available - a.available || a.warehouseId.localeCompare(b.warehouseId),
    );
  if (sources.length < 2) {
    return {
      drafts: [],
      reason: sources.length
        ? `Only ${nodeName(s, sources[0]!.warehouseId)} has both free stock and a free truck, so the order cannot be split across two warehouses.`
        : "No warehouse has both free stock and a free truck, so the order cannot be split.",
    };
  }

  const stores = storesByPreference(s, start);
  const drafts: OptionDraft[] = [];
  let whole: string | null = null;
  for (let i = 0; i < sources.length; i++) {
    for (let j = i + 1; j < sources.length; j++) {
      const a = sources[i]!;
      const b = sources[j]!;
      const first = Math.min(a.available, need);
      const second = Math.min(b.available, need - first);
      if (second <= 0) {
        whole ??= a.warehouseId;
        continue;
      }
      // The second truck must carry its own share.
      const bVehicle = freeVehicle(s, b.warehouseId, x.skuId, second);
      if (!bVehicle) continue;
      const shares = [
        { warehouseId: a.warehouseId, units: first, vehicleId: a.vehicleId },
        { warehouseId: b.warehouseId, units: second, vehicleId: bVehicle },
      ];
      const candidates = stores
        .filter((id) => id !== a.warehouseId && id !== b.warehouseId)
        .map((storageId) =>
          splitDraft(s, start, minute, { storageId, shares }, ctx),
        )
        .filter((d): d is OptionDraft => d !== null);
      const usable = candidates.find(
        (d) =>
          storageRejections(
            s,
            ctx.ops,
            {
              warehouseId: d.split!.storage.warehouseId,
              skuId: x.skuId,
              units: x.quantity,
            },
            d.split!.storage.arriveMinute,
          ).length === 0,
      );
      const chosen = usable ?? candidates[0];
      if (chosen) drafts.push(chosen);
    }
  }
  if (drafts.length) return { drafts, reason: null };
  return {
    drafts,
    reason: whole
      ? `${nodeName(s, whole)} alone has enough free stock for the whole load, so the order is not split.`
      : "No two warehouses can share the order on open roads.",
  };
}
