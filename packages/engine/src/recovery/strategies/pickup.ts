import type {
  NetworkSnapshot,
  OptionArrival,
  Pickup,
  Rejection,
  Shipment,
  WarehouseOps,
} from "../../../../contracts/src/index";
import { positionAt, routeTimeline } from "../../movement";
import { NO_CHANGE, sumTolls, tollDelta, tollOn } from "../cost";
import { closedBy, closedRoads, handlingMinutes } from "../feasibility";
import type { OptionDraft, RecoveryContext } from "../options";
import {
  fastestRoutes,
  nodeName,
  orderArrival,
  routeMetres,
  tripStart,
  type TripStart,
} from "../trip";

/**
 * Passing-truck pickup: the delayed truck takes its load to a hub, where a
 * truck already on its way somewhere else stops, takes the load on, delivers
 * it to the customer, and then carries on to its own destination.
 *
 * - Only hubs are authorised handover points: a load is never moved between
 *   trucks at a roadside junction or a customer's gate.
 * - A passing truck is one whose remaining planned roads go through the hub,
 *   on a single trip (no other load waiting for it). Its new trip keeps its
 *   planned roads to the hub (or the quickest open ones, if a planned road is
 *   closed), then takes the quickest open roads to the customer and on to its
 *   own destination: the customer's stop always comes first.
 * - The handover starts when both trucks are at the hub: if the load gets
 *   there later, the passing truck waits for it. Moving it across takes the
 *   unloading time plus the loading time of the warehouse operations; the
 *   load goes on last, so it comes off first at the customer.
 * - A truck stuck on a closed road cannot hand over or collect a load before
 *   the road reopens; the plan is then ruled out.
 * - The passing truck's own order is checked too: a hard deadline it would
 *   miss rules the plan out; a soft one needs explicit approval, with the
 *   penalty in the cost.
 *
 * Costs, against the rest of both trips: the delayed truck pays only for
 * roads off its planned route on the way to the hub (its skipped roads are
 * not credited, as with a substitution); the passing truck pays for the
 * kilometres and driving minutes its new trip adds (by undisrupted road
 * times, so fog it would meet anyway is not charged to the plan) and for its
 * time at the hub as waiting. Unloading at the hub is charged as handling and
 * loading as dispatch handling. No extra vehicle trip and no replenishment:
 * the same units travel on.
 */

/** Most pickup options kept per shipment, best first. */
export const MAX_PICKUPS = 3;

const roadName = (s: NetworkSnapshot, id: string) =>
  s.roads.edges.find((e) => e.id === id)?.name ?? id;
const truckName = (s: NetworkSnapshot, id: string) =>
  s.vehicles.find((v) => v.id === id)?.name ?? id;

/** "A", "A and B", "A, B and C". */
const listed = (names: string[]) =>
  names.length > 1
    ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`
    : (names[0] ?? "");

/**
 * The closed road a truck is stuck on at a minute, and when it reopens, or
 * null when it is not stuck.
 */
export function strandedAt(
  s: NetworkSnapshot,
  x: Shipment,
  minute: number,
): { edgeId: string; untilMinute: number } | null {
  if (x.status !== "in-transit" || minute <= x.departMinute) return null;
  const t = routeTimeline(s, x);
  const p = positionAt(t, minute);
  if (!p.stranded || !p.leg) return null;
  const piece = p.leg.pieces.find(
    (pc) => pc.startMinute <= minute && minute < pc.endMinute,
  );
  return {
    edgeId: p.leg.edge.id,
    untilMinute: Math.ceil((piece?.endMinute ?? p.leg.endMinute) - 1e-6),
  };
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

const minutesOn = (s: NetworkSnapshot, route: readonly string[]) =>
  route.reduce(
    (n, id) => n + (s.roads.edges.find((e) => e.id === id)?.travelMinutes ?? 0),
    0,
  );

/** Shipments on trucks that could pass the hub, each on a single trip. */
function passingTrips(
  s: NetworkSnapshot,
  cargo: Shipment,
  minute: number,
): { carrier: Shipment; start: TripStart; nodes: string[] }[] {
  const out: { carrier: Shipment; start: TripStart; nodes: string[] }[] = [];
  for (const c of [...s.shipments].sort((a, b) => a.id.localeCompare(b.id))) {
    if (c.id === cargo.id || c.status === "delivered" || c.handoff) continue;
    if (c.vehicleId === cargo.vehicleId) continue;
    const trips = s.shipments.filter(
      (o) => o.vehicleId === c.vehicleId && o.status !== "delivered",
    );
    if (trips.length !== 1) continue;
    const start = tripStart(s, c.id, minute);
    if (!start) continue;
    out.push({
      carrier: c,
      start,
      nodes: nodesOf(s, start.nodeId, start.remaining),
    });
  }
  return out;
}

/** The arrival of the passing truck's own order, with and without the plan. */
function carrierArrival(
  s: NetworkSnapshot,
  c: Shipment,
  withoutEta: number,
  eta: number,
): OptionArrival | null {
  const order = s.orders.find((o) => o.id === c.orderId);
  if (!order) return null;
  const rest = Math.max(
    0,
    ...s.shipments
      .filter((o) => o.orderId === order.id && o.id !== c.id)
      .map((o) => o.deliveredMinute ?? routeTimeline(s, o).arriveMinute),
  );
  const planned = Math.max(withoutEta, rest);
  const arrives = Math.max(eta, rest);
  return {
    orderId: order.id,
    plannedEta: planned,
    eta: arrives,
    minutesLate: Math.max(0, arrives - order.deadlineMinute),
    plannedMinutesLate: Math.max(0, planned - order.deadlineMinute),
  };
}

/**
 * One pickup plan: the delayed shipment's load handed over at `hubId` to the
 * passing shipment `carrierId`. Null when a truck cannot reach the hub, the
 * customer or its own destination on open roads at all.
 */
export function pickupDraft(
  s: NetworkSnapshot,
  start: TripStart,
  minute: number,
  pick: { hubId: string; carrierId: string },
  ctx: RecoveryContext & { ops: WarehouseOps },
): OptionDraft | null {
  const x = start.shipment;
  const order = s.orders.find((o) => o.id === x.orderId);
  const c = s.shipments.find((sh) => sh.id === pick.carrierId);
  const cStart = c ? tripStart(s, c.id, minute) : null;
  if (!order || !c || !cStart) return null;
  const hub = pick.hubId;
  const customer = order.customerId;
  const closedFrom = (m: number) => new Set(closedRoads(s, m).keys());

  // The delayed load, to the hub on open roads.
  const toHub =
    start.nodeId === hub
      ? []
      : fastestRoutes(s, start.nodeId, closedFrom(start.minute)).get(hub)
          ?.route;
  if (!toHub) return null;
  const driven = x.route.length - start.remaining.length;
  if (driven + toHub.length === 0) return null;
  const cargoTrip = toHub.length
    ? routeTimeline(s, {
        id: x.id,
        vehicleId: x.vehicleId,
        route: toHub,
        originId: start.nodeId,
        destinationId: hub,
        departMinute: start.minute,
      })
    : null;
  const cargoArrive = cargoTrip
    ? cargoTrip.arriveMinute
    : Math.ceil(start.minute - 1e-6);

  // The passing truck: its own roads to the hub, then the customer first.
  const closedNow = closedFrom(cStart.minute);
  const cNodes = nodesOf(s, cStart.nodeId, cStart.remaining);
  const atHub = cNodes.indexOf(hub);
  if (atHub < 0) return null;
  const planned = cStart.remaining.slice(0, atHub);
  const seg1 = planned.some((id) => closedNow.has(id))
    ? fastestRoutes(s, cStart.nodeId, closedNow).get(hub)?.route
    : planned;
  const seg2 =
    hub === customer
      ? []
      : fastestRoutes(s, hub, closedNow).get(customer)?.route;
  const seg3 =
    c.destinationId === customer
      ? []
      : fastestRoutes(s, customer, closedNow).get(c.destinationId)?.route;
  if (!seg1 || !seg2 || !seg2.length || !seg3) return null;
  const route = [...seg1, ...seg2, ...seg3];

  const units = x.quantity;
  const unloadMinutes = handlingMinutes(
    units,
    ctx.ops.unloadSecondsPerUnit.value,
  );
  const loadMinutes = handlingMinutes(units, ctx.ops.loadSecondsPerUnit.value);
  const transfer = unloadMinutes + loadMinutes;
  const reachHub = seg1.length
    ? routeTimeline(s, {
        id: c.id,
        vehicleId: c.vehicleId,
        route: seg1,
        originId: cStart.nodeId,
        destinationId: hub,
        departMinute: cStart.minute,
      }).arriveExact
    : cStart.minute;
  const transferStart = Math.max(reachHub, cargoArrive);
  const transferEnd = transferStart + transfer;
  const trip = routeTimeline(s, {
    id: c.id,
    vehicleId: c.vehicleId,
    route,
    originId: cStart.nodeId,
    destinationId: c.destinationId,
    departMinute: cStart.minute,
    notBefore: [{ edgeIndex: seg1.length, minute: transferEnd }],
  });
  const deliverMinute = Math.ceil(
    trip.legs[seg1.length + seg2.length - 1]!.endMinute - 1e-6,
  );
  const withoutEta = routeTimeline(s, c).arriveMinute;

  const cargoTruck = truckName(s, x.vehicleId);
  const passing = truckName(s, c.vehicleId);
  const hubName = nodeName(s, hub);
  const rejections: Rejection[] = [];
  for (const [shipment, truck, role] of [
    [x, cargoTruck, `bring the load to ${hubName}`],
    [c, passing, `reach ${hubName} to collect the load`],
  ] as const) {
    const stuck = strandedAt(s, shipment, minute);
    if (stuck) {
      rejections.push({
        code: "stranded",
        message: `${truck} is stuck on ${roadName(s, stuck.edgeId)}, which ${closedBy(s, stuck.edgeId, minute)} closed; it cannot ${role} before the road reopens.`,
        untilMinute: stuck.untilMinute,
      });
    }
  }

  const arrival = orderArrival(s, start, deliverMinute);
  const own = carrierArrival(s, c, withoutEta, trip.arriveMinute);
  const sku = s.skus.find((k) => k.id === x.skuId);
  const ownSku = s.skus.find((k) => k.id === c.skuId);
  const load = (cargo: number) => ({
    units: c.quantity + cargo,
    grams:
      c.quantity * (ownSku?.unitWeightGrams ?? 0) +
      cargo * (sku?.unitWeightGrams ?? 0),
    litres:
      c.quantity * (ownSku?.unitVolumeLitres ?? 0) +
      cargo * (sku?.unitVolumeLitres ?? 0),
  });
  const vehicle = s.vehicles.find((v) => v.id === c.vehicleId)!;
  const legs: Pickup["legs"] = [
    ...(seg1.length ? [{ fromId: cStart.nodeId, toId: hub, ...load(0) }] : []),
    { fromId: hub, toId: customer, ...load(units) },
    ...(seg3.length
      ? [{ fromId: customer, toId: c.destinationId, ...load(0) }]
      : []),
  ];

  const plannedRoads = new Set(start.remaining);
  const offRoads = toHub.filter((id) => !plannedRoads.has(id));
  const waitingMinutes = Math.round(
    trip.holds.reduce((n, h) => n + h.endMinute - h.startMinute, 0),
  );
  const warnings: string[] = [];
  if (cargoArrive > reachHub) {
    warnings.push(
      `${passing} waits ${Math.ceil(cargoArrive - reachHub - 1e-6)} min at ${hubName} for ${cargoTruck}.`,
    );
  }
  const destName = nodeName(s, c.destinationId);

  return {
    id: `pickup:${x.id}:${hub}:${c.id}`,
    strategy: "pickup",
    title: `${passing} collects the load at ${hubName}, drops it at ${nodeName(s, customer)}${seg3.length ? `, then goes on to ${destName}` : ""}`,
    orderIds: [order.id],
    changes: {
      reroutes: [
        {
          shipmentId: x.id,
          vehicleId: x.vehicleId,
          fromNodeId: start.nodeId,
          fromMinute: start.minute,
          route: toHub,
          destinationId: hub,
        },
        {
          shipmentId: c.id,
          vehicleId: c.vehicleId,
          fromNodeId: cStart.nodeId,
          fromMinute: cStart.minute,
          route,
          handover: {
            hubId: hub,
            edgeIndex: seg1.length,
            fromShipmentId: x.id,
            minutes: transfer,
            minute: transferEnd,
          },
        },
      ],
      newShipments: [
        {
          orderId: order.id,
          skuId: x.skuId,
          quantity: units,
          originId: hub,
          destinationId: customer,
          vehicleId: c.vehicleId,
          route: seg2,
          departMinute: Math.ceil(transferEnd - 1e-6),
          handoff: { fromShipmentId: x.id, carrierShipmentId: c.id },
        },
      ],
      stockMoves: [],
    },
    arrivals: own ? [arrival, own] : [arrival],
    waitingMinutes,
    warnings,
    pickup: {
      hubId: hub,
      cargo: {
        shipmentId: x.id,
        vehicleId: x.vehicleId,
        units,
        arriveMinute: cargoArrive,
      },
      carrier: {
        shipmentId: c.id,
        vehicleId: c.vehicleId,
        ...(c.orderId !== undefined ? { orderId: c.orderId } : {}),
        destinationId: c.destinationId,
        units: c.quantity,
        arriveHubMinute: Math.ceil(reachHub - 1e-6),
        plannedArriveMinute: withoutEta,
        arriveMinute: trip.arriveMinute,
      },
      transfer: {
        startMinute: Math.ceil(transferStart - 1e-6),
        unloadMinutes,
        loadMinutes,
        endMinute: Math.ceil(transferEnd - 1e-6),
      },
      deliverMinute,
      legs,
      capacityGrams: vehicle.capacityGrams,
      capacityLitres: vehicle.capacityLitres,
    },
    rejections,
    quantities: {
      ...NO_CHANGE,
      distance: [
        { vehicleId: x.vehicleId, metres: routeMetres(s, offRoads) },
        {
          vehicleId: c.vehicleId,
          metres: routeMetres(s, route) - routeMetres(s, cStart.remaining),
        },
      ],
      drivingMinutes:
        minutesOn(s, offRoads) +
        minutesOn(s, route) -
        minutesOn(s, cStart.remaining),
      waitingMinutes,
      toll: sumTolls(
        ctx.rates,
        tollOn(ctx.rates, ctx.stretches, [offRoads]),
        tollDelta(ctx.rates, ctx.stretches, cStart.remaining, route),
      ),
      handledUnits: units,
      dispatchedUnits: units,
      late: [arrival, ...(own ? [own] : [])].map((a) => ({
        orderId: a.orderId,
        minutesLate: a.minutesLate,
        plannedMinutesLate: a.plannedMinutesLate,
      })),
    },
  };
}

/**
 * Every pickup for a delayed load on its way to a customer: one per hub and
 * passing truck. When there is none, the reason, in plain words.
 */
export function pickupPlans(
  s: NetworkSnapshot,
  start: TripStart,
  minute: number,
  ctx: RecoveryContext & { ops: WarehouseOps },
): { drafts: OptionDraft[]; reason: string | null } {
  const x = start.shipment;
  if (x.status !== "in-transit" || x.orderId === undefined || x.handoff) {
    return {
      drafts: [],
      reason:
        x.status === "in-transit"
          ? "This load has already been handed over once; it is not handed over again."
          : "The load has not left its warehouse, so there is nothing to hand over.",
    };
  }
  const order = s.orders.find((o) => o.id === x.orderId);
  if (!order || order.customerId !== x.destinationId) {
    return { drafts: [], reason: null };
  }
  const hubs = s.locations
    .filter((l) => l.kind === "hub")
    .map((l) => l.id)
    .sort();
  if (!hubs.length) {
    return {
      drafts: [],
      reason: "There is no hub where a load may be moved to another truck.",
    };
  }
  const trips = passingTrips(s, x, minute);
  const drafts: OptionDraft[] = [];
  for (const hub of hubs) {
    for (const t of trips) {
      if (!t.nodes.includes(hub)) continue;
      const d = pickupDraft(
        s,
        start,
        minute,
        { hubId: hub, carrierId: t.carrier.id },
        ctx,
      );
      if (d) drafts.push(d);
    }
  }
  if (drafts.length) return { drafts, reason: null };
  const names = listed(hubs.map((h) => nodeName(s, h)));
  return {
    drafts,
    reason: trips.some((t) => hubs.some((h) => t.nodes.includes(h)))
      ? `No truck passing ${names} can reach it and the customer on open roads.`
      : `No other truck on the road passes ${names} on its way, so none can collect the load there.`,
  };
}
