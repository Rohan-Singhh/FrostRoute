import type {
  BreakdownOps,
  Disruption,
  NetworkSnapshot,
  NewShipment,
  Rejection,
  StockMove,
  SupplyStep,
  WarehouseOps,
} from "../../../../contracts/src/index";
import { breakdownWindow, routeTimeline, type Timeline } from "../../movement";
import { NO_CHANGE, tollOn } from "../cost";
import { closedRoads, handlingMinutes } from "../feasibility";
import type { OptionDraft, RecoveryContext } from "../options";
import {
  fastestRoutes,
  nodeName,
  orderArrival,
  routeMetres,
  type TripStart,
} from "../trip";
import { freeVehicle, routeBetween } from "./substitute";

/**
 * Relief runs for a truck that has broken down on its way to a customer.
 *
 * - Rescue: a free truck drives from its warehouse to where the truck stopped,
 *   the load is moved across by hand and the e-way bill's vehicle number is
 *   updated, and the relief truck delivers the load to the customer.
 * - Recover: two things at once. Another warehouse sends the customer the
 *   same number of units on its own free truck, and a free truck drives to
 *   the broken-down one, takes the load and brings it back to its warehouse,
 *   where the units go back on the shelf.
 *
 * Both start as soon as the plan is approved; the relief truck waits at the
 * site if it gets there first. The broken-down truck's load ends at the site,
 * and the truck stays there until it is repaired (its run home after that is
 * not modelled, as with a diverted truck).
 *
 * Costs, against the rest of the original trip: every kilometre and minute
 * the relief trip drives is extra (it would not have driven at all), its time
 * at the site is waiting, and moving the load across counts as unloading
 * (handling) and loading (dispatch handling), with one extra vehicle trip.
 * The broken-down truck's repair wait is the same whatever is chosen, so it
 * is not charged to any plan. Recover adds the replacement's picking and
 * loading, a second vehicle trip, unloading the recovered units at the
 * relief truck's warehouse and restocking the supplier.
 */

/** Most relief warehouses tried per plan kind. */
export const MAX_RESCUES = 2;

/**
 * The breakdown holding a truck now or ahead of it, not yet repaired, with
 * when it really holds the truck (it may reach the place later than planned).
 */
export function activeBreakdown(
  s: NetworkSnapshot,
  vehicleId: string,
  minute: number,
): (Disruption & { holdStart: number; holdEnd: number }) | null {
  for (const d of s.disruptions) {
    if (d.kind !== "breakdown" || d.vehicleId !== vehicleId) continue;
    const w = breakdownWindow(s, d);
    if (w && w.endMinute > minute) {
      return { ...d, holdStart: w.startMinute, holdEnd: w.endMinute };
    }
  }
  return null;
}

/** The nodes a route passes, starting with the node it leaves from. */
function nodesOf(s: NetworkSnapshot, from: string, route: readonly string[]) {
  const edges = new Map(s.roads.edges.map((e) => [e.id, e]));
  const out = [from];
  let at = from;
  for (const id of route) {
    const e = edges.get(id)!;
    at = e.from === at ? e.to : e.from;
    out.push(at);
  }
  return out;
}

const truckName = (s: NetworkSnapshot, id: string) =>
  s.vehicles.find((v) => v.id === id)?.name ?? id;

/** Minutes driving and holding on a timeline. */
function minutesOf(t: Timeline) {
  const driving = t.legs.reduce((n, l) => n + l.endMinute - l.startMinute, 0);
  const holding = t.holds.reduce((n, h) => n + h.endMinute - h.startMinute, 0);
  return { driving, holding };
}

interface Site {
  breakdown: Disruption & { holdStart: number; holdEnd: number };
  nodeId: string;
  /** Roads from the plan's start to the site: empty when the truck is there. */
  toSite: string[];
  /** When the load is at the site, ready to move across. */
  loadReady: number;
  /** When the truck reaches (or reached) the site. */
  stopMinute: number;
}

/** Where a broken-down truck's load can be collected, or null. */
export function breakdownSite(
  s: NetworkSnapshot,
  start: TripStart,
  minute: number,
): Site | null {
  const x = start.shipment;
  if (x.status !== "in-transit" || x.handoff) return null;
  const d = activeBreakdown(s, x.vehicleId, minute);
  if (!d || d.nodeId === undefined) return null;
  const nodes = nodesOf(s, start.nodeId, start.remaining);
  const at = nodes.indexOf(d.nodeId);
  // The site must be where the truck is or ahead of it, and not the customer.
  if (at < 0 || d.nodeId === x.destinationId) return null;
  const toSite = start.remaining.slice(0, at);
  return {
    breakdown: d,
    nodeId: d.nodeId,
    toSite,
    stopMinute: Math.ceil(d.holdStart - 1e-6),
    // The load is ready once the truck has stopped and the plan has started.
    loadReady: Math.max(d.holdStart, start.minute),
  };
}

interface Relief {
  vehicleId: string;
  warehouseId: string;
  route: string[];
  edgeIndex: number;
  departMinute: number;
  arriveSite: number;
  transferStart: number;
  transferMinutes: number;
  transferEnd: number;
  timeline: Timeline;
}

/**
 * A relief trip from a warehouse with a free truck, through the site, to
 * `toId`: null when there is no free truck there or no road.
 */
function reliefTrip(
  s: NetworkSnapshot,
  site: Site,
  warehouseId: string,
  toId: string,
  units: number,
  skuId: string,
  minute: number,
  ops: BreakdownOps,
  exclude: ReadonlySet<string>,
): Relief | null {
  const vehicleId = freeVehicle(s, warehouseId, skuId, units, exclude);
  if (!vehicleId) return null;
  const now = Math.ceil(minute);
  const closed = new Set(closedRoads(s, now).keys());
  const there =
    warehouseId === site.nodeId
      ? { route: [] as string[] }
      : routeBetween(s, warehouseId, site.nodeId, closed);
  const onward = routeBetween(s, site.nodeId, toId, closed);
  if (!there || !onward || !onward.route.length) return null;
  const route = [...there.route, ...onward.route];
  const reach = (depart: number) =>
    there.route.length
      ? routeTimeline(s, {
          id: `relief:${vehicleId}`,
          vehicleId,
          route: there.route,
          originId: warehouseId,
          destinationId: site.nodeId,
          departMinute: depart,
        }).arriveExact
      : depart;
  // Leave now, or later so as to get there about when the load is ready
  // rather than wait at the roadside.
  const drive = reach(now) - now;
  const departMinute = Math.max(now, Math.floor(site.loadReady - drive));
  const arriveSite = reach(departMinute);
  const transferMinutes =
    handlingMinutes(units, ops.transshipSecondsPerUnit.value) +
    ops.paperworkMinutes.value;
  const transferStart = Math.max(arriveSite, site.loadReady);
  const transferEnd = transferStart + transferMinutes;
  const timeline = routeTimeline(s, {
    id: `relief:${vehicleId}`,
    vehicleId,
    route,
    originId: warehouseId,
    destinationId: toId,
    departMinute,
    notBefore: [{ edgeIndex: there.route.length, minute: transferEnd }],
  });
  return {
    vehicleId,
    warehouseId,
    route,
    edgeIndex: there.route.length,
    departMinute,
    arriveSite,
    transferStart,
    transferMinutes,
    transferEnd,
    timeline,
  };
}

/** Warehouses by how quickly a truck from them reaches the site. */
function nearestWarehouses(s: NetworkSnapshot, siteId: string): string[] {
  const reach = fastestRoutes(s, siteId);
  return s.warehouses
    .map((w) => w.locationId)
    .filter((id) => reach.has(id))
    .sort(
      (a, b) =>
        reach.get(a)!.minutes - reach.get(b)!.minutes || a.localeCompare(b),
    );
}

const relieved = (x: TripStart["shipment"], site: Site, start: TripStart) => ({
  shipmentId: x.id,
  vehicleId: x.vehicleId,
  fromNodeId: start.nodeId,
  fromMinute: start.minute,
  route: site.toSite,
  destinationId: site.nodeId,
});

const reliefShipment = (
  x: TripStart["shipment"],
  r: Relief,
  toId: string,
  orderId: string | undefined,
): NewShipment => ({
  ...(orderId !== undefined ? { orderId } : {}),
  skuId: x.skuId,
  quantity: x.quantity,
  originId: r.warehouseId,
  destinationId: toId,
  vehicleId: r.vehicleId,
  route: r.route,
  departMinute: r.departMinute,
  collect: {
    shipmentId: x.id,
    edgeIndex: r.edgeIndex,
    minutes: r.transferMinutes,
  },
  ...(orderId === undefined ? { receiveAs: "available" as const } : {}),
});

const rescueDetail = (
  x: TripStart["shipment"],
  site: Site,
  r: Relief,
  toId: string,
  supply?: SupplyStep,
) => ({
  siteId: site.nodeId,
  broken: {
    vehicleId: x.vehicleId,
    shipmentId: x.id,
    cause: site.breakdown.cause ?? ("engine" as const),
    units: x.quantity,
    stopMinute: site.stopMinute,
    repairedMinute: Math.ceil(site.breakdown.holdEnd - 1e-6),
  },
  relief: {
    vehicleId: r.vehicleId,
    fromWarehouseId: r.warehouseId,
    departMinute: r.departMinute,
    arriveSiteMinute: Math.ceil(r.arriveSite - 1e-6),
    toId,
    arriveMinute: r.timeline.arriveMinute,
    route: r.route,
  },
  transfer: {
    startMinute: Math.ceil(r.transferStart - 1e-6),
    minutes: r.transferMinutes,
    endMinute: Math.ceil(r.transferEnd - 1e-6),
  },
  ...(supply ? { supply } : {}),
});

const ewayWarning = (s: NetworkSnapshot, r: Relief) =>
  `Before ${truckName(s, r.vehicleId)} moves on, update Part B of the e-way bill to its vehicle number, with the reason "breakdown".`;

/**
 * Rescue: the nearest warehouses' free trucks drive to the broken-down
 * truck, take its load and deliver it to the customer.
 */
export function rescuePlans(
  s: NetworkSnapshot,
  start: TripStart,
  minute: number,
  ctx: RecoveryContext & { ops: WarehouseOps; breakdowns: BreakdownOps },
): OptionDraft[] {
  const x = start.shipment;
  const site = breakdownSite(s, start, minute);
  const order = s.orders.find((o) => o.id === x.orderId);
  if (!site || !order || order.customerId !== x.destinationId) return [];
  const out: OptionDraft[] = [];
  for (const warehouseId of nearestWarehouses(s, site.nodeId)) {
    if (out.length >= MAX_RESCUES) break;
    const r = reliefTrip(
      s,
      site,
      warehouseId,
      order.customerId,
      x.quantity,
      x.skuId,
      minute,
      ctx.breakdowns,
      new Set(),
    );
    if (!r) continue;
    const arrival = orderArrival(s, start, r.timeline.arriveMinute);
    const m = minutesOf(r.timeline);
    const relief = truckName(s, r.vehicleId);
    out.push({
      id: `rescue:${x.id}:${warehouseId}:${r.vehicleId}`,
      strategy: "rescue",
      title: `${relief} drives from ${nodeName(s, warehouseId)} to ${truckName(s, x.vehicleId)} at ${nodeName(s, site.nodeId)}, takes the load and delivers it to ${nodeName(s, order.customerId)}`,
      orderIds: [order.id],
      changes: {
        reroutes: [relieved(x, site, start)],
        newShipments: [reliefShipment(x, r, order.customerId, order.id)],
        stockMoves: [],
      },
      arrivals: [arrival],
      waitingMinutes: Math.round(m.holding),
      warnings: [ewayWarning(s, r)],
      rescue: rescueDetail(x, site, r, order.customerId),
      quantities: {
        ...NO_CHANGE,
        distance: [{ vehicleId: r.vehicleId, metres: routeMetres(s, r.route) }],
        drivingMinutes: Math.round(m.driving),
        waitingMinutes: Math.round(m.holding),
        toll: tollOn(ctx.rates, ctx.stretches, [r.route]),
        handledUnits: x.quantity,
        dispatchedUnits: x.quantity,
        vehicleTrips: 1,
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
  return out;
}

/**
 * Recover: each warehouse that could supply the order sends it on a free
 * truck, while the nearest other free truck brings the stuck load back to
 * its own warehouse.
 */
export function recoverPlans(
  s: NetworkSnapshot,
  start: TripStart,
  minute: number,
  ctx: RecoveryContext & { ops: WarehouseOps; breakdowns: BreakdownOps },
): OptionDraft[] {
  const x = start.shipment;
  const site = breakdownSite(s, start, minute);
  const order = s.orders.find((o) => o.id === x.orderId);
  if (!site || !order || order.customerId !== x.destinationId) return [];
  const units = x.quantity;
  const ops = ctx.ops;
  const out: OptionDraft[] = [];
  const suppliers = s.warehouses
    .map((w) => w.locationId)
    .sort((a, b) => a.localeCompare(b));
  for (const supplierId of suppliers) {
    const supplier = s.warehouses.find((w) => w.locationId === supplierId)!;
    const supplyTruck = freeVehicle(s, supplierId, x.skuId, units);
    if (!supplyTruck) continue;
    // The supply: picked and loaded from now (or opening), then driven.
    const loadMinutes = handlingMinutes(units, ops.loadSecondsPerUnit.value);
    const loadStart = Math.max(Math.ceil(minute), supplier.receivingOpenMinute);
    const departMinute = loadStart + loadMinutes;
    const toCustomer = routeBetween(
      s,
      supplierId,
      order.customerId,
      new Set(closedRoads(s, departMinute).keys()),
    );
    if (!toCustomer || !toCustomer.route.length) continue;
    const supplyTrip = routeTimeline(s, {
      id: `supply:${supplyTruck}`,
      vehicleId: supplyTruck,
      route: toCustomer.route,
      originId: supplierId,
      destinationId: order.customerId,
      departMinute,
    });
    // The recovery: the nearest other free truck, back to its warehouse.
    let r: Relief | null = null;
    for (const warehouseId of nearestWarehouses(s, site.nodeId)) {
      r = reliefTrip(
        s,
        site,
        warehouseId,
        warehouseId,
        units,
        x.skuId,
        minute,
        ctx.breakdowns,
        new Set([supplyTruck]),
      );
      if (r) break;
    }
    if (!r) continue;
    const arrival = orderArrival(s, start, supplyTrip.arriveMinute);
    const supplyMinutes = minutesOf(supplyTrip);
    const reliefMinutes = minutesOf(r.timeline);
    const supply: SupplyStep = {
      warehouseId: supplierId,
      vehicleId: supplyTruck,
      units,
      loadStartMinute: loadStart,
      loadMinutes,
      departMinute,
      arriveMinute: supplyTrip.arriveMinute,
      route: toCustomer.route,
    };
    const stockMoves: StockMove[] = [
      {
        warehouseId: supplierId,
        skuId: x.skuId,
        units,
        from: "available",
        to: "reserved",
      },
    ];
    const rejections: Rejection[] = [];
    const home = nodeName(s, r.warehouseId);
    out.push({
      id: `recover:${x.id}:${supplierId}:${r.warehouseId}:${r.vehicleId}`,
      strategy: "recover",
      title: `${nodeName(s, supplierId)} supplies ${nodeName(s, order.customerId)}; ${truckName(s, r.vehicleId)} brings ${truckName(s, x.vehicleId)}'s load back from ${nodeName(s, site.nodeId)} to ${home}`,
      orderIds: [order.id],
      changes: {
        reroutes: [relieved(x, site, start)],
        newShipments: [
          {
            orderId: order.id,
            skuId: x.skuId,
            quantity: units,
            originId: supplierId,
            destinationId: order.customerId,
            vehicleId: supplyTruck,
            route: toCustomer.route,
            departMinute,
          },
          reliefShipment(x, r, r.warehouseId, undefined),
        ],
        stockMoves,
      },
      arrivals: [arrival],
      waitingMinutes: Math.round(supplyMinutes.holding + reliefMinutes.holding),
      warnings: [ewayWarning(s, r)],
      rescue: rescueDetail(x, site, r, r.warehouseId, supply),
      rejections,
      quantities: {
        ...NO_CHANGE,
        distance: [
          { vehicleId: supplyTruck, metres: toCustomer.metres },
          { vehicleId: r.vehicleId, metres: routeMetres(s, r.route) },
        ],
        drivingMinutes: Math.round(
          supplyMinutes.driving + reliefMinutes.driving,
        ),
        waitingMinutes: Math.round(
          supplyMinutes.holding + reliefMinutes.holding,
        ),
        toll: tollOn(ctx.rates, ctx.stretches, [toCustomer.route, r.route]),
        // Moved across at the site, then unloaded at the relief truck's warehouse.
        handledUnits: units * 2,
        // Loaded onto the relief truck, and picked and loaded at the supplier.
        dispatchedUnits: units * 2,
        vehicleTrips: 2,
        replenishedUnits: units,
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
  return out;
}
