import type {
  NetworkSnapshot,
  Rejection,
  Shipment,
  StockMove,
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
import {
  fastestRoutes,
  nodeName,
  orderArrival,
  type FastRoute,
  type TripStart,
} from "../trip";

/**
 * Warehouse substitution: the truck takes its load to a warehouse it can
 * reach on open roads, where it is unloaded and stored, and another
 * warehouse sends the same number of equivalent units to the customer on a
 * free truck of its own.
 *
 * How it is priced, against the rest of the original trip:
 * - The diverted truck pays only for roads off its planned route on the way
 *   to the store. Its planned onward distance is not credited: its trip now
 *   ends at the warehouse, its run home differs and is not modelled, and
 *   crediting the kilometres it skips would claim a saving the demo cannot
 *   show.
 * - The replacement truck's whole trip to the customer is extra, one way,
 *   as every trip here is priced (no return run).
 * - Unloading and storing at the store, picking and loading at the supplier,
 *   one extra vehicle trip and restocking the supplier's units are counted
 *   with the rate card's rates (unknown on the corridor card, so partial).
 */

/** Ways a warehouse can take the load and others can supply the order. */
export interface SubstitutePick {
  storageId: string;
  supplierId: string;
}

const placeName = (s: NetworkSnapshot, id: string) => nodeName(s, id);

/** Minutes driving and holding on a timeline, split by roads on or off a set. */
function driven(
  s: NetworkSnapshot,
  t: Timeline,
  offRoute: (edgeId: string) => boolean,
) {
  let minutes = 0;
  for (const l of t.legs) {
    if (offRoute(l.edge.id)) minutes += l.endMinute - l.startMinute;
  }
  // A broken-down truck's repair wait is the same under every plan.
  const holding = holdMinutes(s, t.holds).charged;
  return { minutes, holding };
}

/** A free truck parked at the warehouse that can carry the load, by ID. */
export function freeVehicle(
  s: NetworkSnapshot,
  warehouseId: string,
  skuId: string,
  units: number,
  exclude: ReadonlySet<string> = new Set(),
): string | null {
  const sku = s.skus.find((k) => k.id === skuId);
  const v = [...s.vehicles]
    .sort((a, b) => a.id.localeCompare(b.id))
    .find(
      (v) =>
        !exclude.has(v.id) &&
        v.locationId === warehouseId &&
        v.status === "idle" &&
        !s.shipments.some(
          (x) => x.vehicleId === v.id && x.status !== "delivered",
        ) &&
        (!sku ||
          (v.storageClasses.includes(sku.storageClass) &&
            units * sku.unitWeightGrams <= v.capacityGrams &&
            units * sku.unitVolumeLitres <= v.capacityLitres)),
    );
  return v?.id ?? null;
}

/** The roads driven before the plan's start node. */
const drivenPrefix = (x: Shipment, start: TripStart) =>
  x.route.slice(0, x.route.length - start.remaining.length);

/** Quickest route between two nodes on open roads, or, failing that, on any road (so its closure can be named). */
export function routeBetween(
  s: NetworkSnapshot,
  from: string,
  to: string,
  closed: ReadonlySet<string>,
): FastRoute | null {
  return (
    fastestRoutes(s, from, closed).get(to) ??
    fastestRoutes(s, from).get(to) ??
    null
  );
}

/**
 * One substitution plan: store the shipment's load at `storageId` and supply
 * the order from `supplierId`, worked out from `minute`. Null when either
 * warehouse cannot be reached by road at all.
 */
export function substituteDraft(
  s: NetworkSnapshot,
  start: TripStart,
  minute: number,
  pick: SubstitutePick,
  ctx: RecoveryContext & { ops: WarehouseOps },
): OptionDraft | null {
  const x = start.shipment;
  const order = s.orders.find((o) => o.id === x.orderId);
  const supplier = s.warehouses.find((w) => w.locationId === pick.supplierId);
  if (!order || !supplier) return null;
  const units = x.quantity;
  const ops = ctx.ops;

  // The diverted load: from the plan's start to the store, on open roads.
  const toStore = routeBetween(
    s,
    start.nodeId,
    pick.storageId,
    new Set(closedRoads(s, start.minute).keys()),
  );
  if (!toStore) return null;
  if (drivenPrefix(x, start).length + toStore.route.length === 0) return null;
  const storeTrip = routeTimeline(s, {
    id: x.id,
    vehicleId: x.vehicleId,
    route: toStore.route,
    originId: start.nodeId,
    destinationId: pick.storageId,
    departMinute: start.minute,
  });
  const storage = s.warehouses.find((w) => w.locationId === pick.storageId);
  const unloadMinutes = handlingMinutes(units, ops.unloadSecondsPerUnit.value);
  const unloadStart = Math.max(
    storeTrip.arriveMinute,
    storage?.receivingOpenMinute ?? 0,
  );

  // The replacement: picked and loaded from now (or opening), then driven.
  const loadMinutes = handlingMinutes(units, ops.loadSecondsPerUnit.value);
  const loadStart = Math.max(Math.ceil(minute), supplier.receivingOpenMinute);
  const departMinute = loadStart + loadMinutes;
  const toCustomer = routeBetween(
    s,
    pick.supplierId,
    order.customerId,
    new Set(closedRoads(s, departMinute).keys()),
  );
  if (!toCustomer) return null;
  const supplyTrip = routeTimeline(s, {
    id: x.id,
    route: toCustomer.route,
    originId: pick.supplierId,
    destinationId: order.customerId,
    departMinute,
  });
  const vehicleId = freeVehicle(s, pick.supplierId, x.skuId, units);
  const arrival = orderArrival(s, start, supplyTrip.arriveMinute);

  // Only roads off the planned route count for the diverted truck.
  const planned = new Set(start.remaining);
  const offRoads = toStore.route.filter((id) => !planned.has(id));
  const edges = new Map(s.roads.edges.map((e) => [e.id, e]));
  const offMetres = offRoads.reduce(
    (n, id) => n + (edges.get(id)?.lengthMetres ?? 0),
    0,
  );
  const store = driven(s, storeTrip, (id) => !planned.has(id));
  const supply = driven(s, supplyTrip, () => true);
  const waitingMinutes = Math.round(store.holding + supply.holding);

  const rejections: Rejection[] = [];
  if (!vehicleId) {
    rejections.push({
      code: "no-vehicle",
      message: `${placeName(s, pick.supplierId)} has no free truck that can carry the load.`,
    });
  }

  const stockMoves: StockMove[] = [
    {
      warehouseId: pick.supplierId,
      skuId: x.skuId,
      units,
      from: "available",
      to: "reserved",
    },
    {
      warehouseId: pick.storageId,
      skuId: x.skuId,
      units,
      from: "in-transit",
      to: "stored",
    },
  ];
  const vehicle = s.vehicles.find((v) => v.id === x.vehicleId)?.name;
  const warnings: string[] = [];
  if (storage && storeTrip.arriveMinute < storage.receivingOpenMinute) {
    warnings.push(
      `${vehicle ?? x.vehicleId} reaches ${placeName(s, pick.storageId)} before it opens and waits to unload.`,
    );
  }

  return {
    id: `substitute:${x.id}:${pick.storageId}:${pick.supplierId}`,
    strategy: "substitute",
    title: `Store the load at ${placeName(s, pick.storageId)}; ${placeName(s, pick.supplierId)} supplies ${placeName(s, order.customerId)}`,
    orderIds: [order.id],
    changes: {
      reroutes: [
        {
          shipmentId: x.id,
          vehicleId: x.vehicleId,
          fromNodeId: start.nodeId,
          fromMinute: start.minute,
          route: toStore.route,
          destinationId: pick.storageId,
          receiveAs: "stored",
        },
      ],
      newShipments: vehicleId
        ? [
            {
              orderId: order.id,
              skuId: x.skuId,
              quantity: units,
              originId: pick.supplierId,
              destinationId: order.customerId,
              vehicleId,
              route: toCustomer.route,
              departMinute,
            },
          ]
        : [],
      stockMoves,
    },
    arrivals: [arrival],
    waitingMinutes,
    warnings,
    substitution: {
      storage: {
        warehouseId: pick.storageId,
        shipmentId: x.id,
        vehicleId: x.vehicleId,
        units,
        arriveMinute: storeTrip.arriveMinute,
        unloadStartMinute: unloadStart,
        unloadMinutes,
        storedDays: ops.storageDays.value,
        disposition: ops.disposition.text,
      },
      supply: {
        warehouseId: pick.supplierId,
        vehicleId,
        units,
        loadStartMinute: loadStart,
        loadMinutes,
        departMinute,
        arriveMinute: supplyTrip.arriveMinute,
        route: toCustomer.route,
      },
    },
    rejections,
    quantities: {
      ...NO_CHANGE,
      distance: [
        { vehicleId: x.vehicleId, metres: offMetres },
        {
          vehicleId: vehicleId ?? "replacement truck",
          metres: toCustomer.metres,
        },
      ],
      drivingMinutes: Math.round(store.minutes + supply.minutes),
      waitingMinutes,
      toll: tollOn(ctx.rates, ctx.stretches, [offRoads, toCustomer.route]),
      handledUnits: units,
      storedUnitDays: units * ops.storageDays.value,
      dispatchedUnits: units,
      vehicleTrips: 1,
      replenishedUnits: units,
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
 * Warehouses a truck could take its load to on open roads, best first: those
 * on its planned route (no extra driving), then the fewest kilometres off it,
 * then the quickest to reach.
 */
export function storesByPreference(
  s: NetworkSnapshot,
  start: TripStart,
): string[] {
  const reach = fastestRoutes(
    s,
    start.nodeId,
    new Set(closedRoads(s, start.minute).keys()),
  );
  const planned = new Set(start.remaining);
  const edges = new Map(s.roads.edges.map((e) => [e.id, e]));
  const offRoute = (id: string) =>
    reach
      .get(id)!
      .route.filter((e) => !planned.has(e))
      .reduce((n, e) => n + (edges.get(e)?.lengthMetres ?? 0), 0);
  return s.warehouses
    .map((w) => w.locationId)
    .filter((id) => reach.has(id))
    .sort(
      (a, b) =>
        offRoute(a) - offRoute(b) ||
        reach.get(a)!.minutes - reach.get(b)!.minutes ||
        a.localeCompare(b),
    );
}

/**
 * Every substitution for a shipment on its way to a customer: one per
 * warehouse that might supply the order, each storing the load at the first
 * other warehouse the truck can reach on open roads that has room and is
 * receiving (or, when none can, the first, with its reasons). Warehouses on
 * the planned route come first, then the fewest kilometres off it, then the
 * quickest to reach.
 */
export function substitutePlans(
  s: NetworkSnapshot,
  start: TripStart,
  minute: number,
  ctx: RecoveryContext & { ops: WarehouseOps },
): OptionDraft[] {
  const x = start.shipment;
  // A load still at its origin is not diverted: it is simply not sent.
  if (x.status !== "in-transit" || x.orderId === undefined) return [];
  const order = s.orders.find((o) => o.id === x.orderId);
  if (!order || order.customerId !== x.destinationId) return [];

  const stores = storesByPreference(s, start);
  const suppliers = s.warehouses
    .map((w) => w.locationId)
    .sort((a, b) => a.localeCompare(b));

  const out: OptionDraft[] = [];
  for (const supplierId of suppliers) {
    const drafts = stores
      .filter((id) => id !== supplierId)
      .map((storageId) =>
        substituteDraft(s, start, minute, { storageId, supplierId }, ctx),
      )
      .filter((d): d is OptionDraft => d !== null);
    const usable = drafts.find(
      (d) =>
        storageRejections(
          s,
          ctx.ops,
          {
            warehouseId: d.substitution!.storage.warehouseId,
            skuId: x.skuId,
            units: x.quantity,
          },
          d.substitution!.storage.arriveMinute,
        ).length === 0,
    );
    const chosen = usable ?? drafts[0];
    if (chosen) out.push(chosen);
  }
  return out;
}
