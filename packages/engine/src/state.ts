import type {
  InventorySummary,
  NetworkSnapshot,
} from "../../contracts/src/index";
import {
  RouteError,
  nodePositions,
  polylineMetres,
  haversineMetres,
  routeTimeline,
  type LngLat,
} from "./movement";

/**
 * Cross-record rules the Zod schema cannot express. A snapshot with any
 * violation must never be stored or acted on. Pure: no I/O, no clock.
 */
export interface Violation {
  rule:
    | "duplicate-id"
    | "unknown-reference"
    | "wrong-location-kind"
    | "storage-incompatible"
    | "warehouse-over-capacity"
    | "vehicle-overloaded"
    | "order-overcommitted"
    | "reservation-shortfall"
    | "sku-mismatch"
    | "road-geometry"
    | "route-invalid"
    | "shipment-state"
    | "vehicle-route-conflict"
    | "handoff-invalid"
    | "disruption-invalid";
  message: string;
}

function duplicates(values: string[]): string[] {
  const seen = new Set<string>();
  const dupes = new Set<string>();
  for (const v of values) (seen.has(v) ? dupes : seen).add(v);
  return [...dupes];
}

export function validateNetwork(s: NetworkSnapshot): Violation[] {
  const out: Violation[] = [];
  const add = (rule: Violation["rule"], message: string) =>
    out.push({ rule, message });

  // Unique identities, including one stock row per warehouse and SKU.
  const idSets: [string, string[]][] = [
    ["warehouse", s.warehouses.map((w) => w.locationId)],
    ["SKU", s.skus.map((k) => k.id)],
    ["vehicle", s.vehicles.map((v) => v.id)],
    ["order", s.orders.map((o) => o.id)],
    ["shipment", s.shipments.map((x) => x.id)],
    ["stock row", s.stock.map((r) => `${r.warehouseId}/${r.skuId}`)],
    // Locations and junctions share one namespace: both are road nodes.
    [
      "road node",
      [...s.locations.map((l) => l.id), ...s.roads.junctions.map((j) => j.id)],
    ],
    ["road", s.roads.edges.map((e) => e.id)],
    ["fog zone", s.fogZones.map((z) => z.id)],
    ["disruption", s.disruptions.map((d) => d.id)],
  ];
  for (const [what, ids] of idSets) {
    for (const d of duplicates(ids))
      add("duplicate-id", `Duplicate ${what} ${d}`);
  }

  const locations = new Map(s.locations.map((l) => [l.id, l]));
  const warehouses = new Map(s.warehouses.map((w) => [w.locationId, w]));
  const skus = new Map(s.skus.map((k) => [k.id, k]));
  const vehicles = new Map(s.vehicles.map((v) => [v.id, v]));
  const orders = new Map(s.orders.map((o) => [o.id, o]));

  const requireKind = (
    locationId: string,
    kinds: string[],
    context: string,
  ): boolean => {
    const loc = locations.get(locationId);
    if (!loc) {
      add("unknown-reference", `${context}: unknown location ${locationId}`);
      return false;
    }
    if (!kinds.includes(loc.kind)) {
      add(
        "wrong-location-kind",
        `${context}: ${locationId} is a ${loc.kind}, expected ${kinds.join(" or ")}`,
      );
      return false;
    }
    return true;
  };

  for (const w of s.warehouses) {
    requireKind(w.locationId, ["warehouse"], `Warehouse ${w.locationId}`);
  }

  // Roads: endpoints are known nodes, geometry starts and ends at them, and the
  // stated length is plausible for the drawn line (catches typos in hand-made data).
  const nodes = nodePositions(s);
  for (const e of s.roads.edges) {
    const from = nodes.get(e.from);
    const to = nodes.get(e.to);
    if (!from || !to) {
      add(
        "unknown-reference",
        `Road ${e.id} joins unknown node ${from ? e.to : e.from}`,
      );
      continue;
    }
    const first = e.coordinates[0] as LngLat;
    const last = e.coordinates[e.coordinates.length - 1] as LngLat;
    if (e.from === e.to) {
      add("road-geometry", `Road ${e.id} starts and ends at ${e.from}`);
    }
    if (
      haversineMetres(first, from) > 2000 ||
      haversineMetres(last, to) > 2000
    ) {
      add(
        "road-geometry",
        `Road ${e.id} geometry does not join ${e.from} and ${e.to}`,
      );
    }
    const drawn = polylineMetres(e.coordinates as LngLat[]);
    if (e.lengthMetres < drawn * 0.95 || e.lengthMetres > drawn * 1.6) {
      add(
        "road-geometry",
        `Road ${e.id} is ${e.lengthMetres} m but its line is ${Math.round(drawn)} m`,
      );
    }
  }
  for (const v of s.vehicles) {
    requireKind(
      v.locationId,
      ["warehouse", "hub", "customer"],
      `Vehicle ${v.id}`,
    );
  }

  // Stock rows: known site and SKU, compatible storage, within site capacity.
  const unitsAtSite = new Map<string, number>();
  for (const r of s.stock) {
    const wh = warehouses.get(r.warehouseId);
    const sku = skus.get(r.skuId);
    if (!wh)
      add("unknown-reference", `Stock at unknown warehouse ${r.warehouseId}`);
    if (!sku) add("unknown-reference", `Stock of unknown SKU ${r.skuId}`);
    if (wh && sku && !wh.storageClasses.includes(sku.storageClass)) {
      add(
        "storage-incompatible",
        `${r.warehouseId} cannot hold ${sku.storageClass} SKU ${r.skuId}`,
      );
    }
    unitsAtSite.set(
      r.warehouseId,
      (unitsAtSite.get(r.warehouseId) ?? 0) +
        r.available +
        r.reserved +
        r.stored,
    );
  }
  for (const [site, units] of unitsAtSite) {
    const capacity = warehouses.get(site)?.capacityUnits;
    if (capacity !== undefined && units > capacity) {
      add(
        "warehouse-over-capacity",
        `${site} holds ${units} units, capacity ${capacity}`,
      );
    }
  }

  for (const o of s.orders) {
    requireKind(o.customerId, ["customer"], `Order ${o.id}`);
    if (!skus.has(o.skuId))
      add("unknown-reference", `Order ${o.id}: unknown SKU ${o.skuId}`);
  }

  // Handovers: a load that ends at a hub is taken on by exactly one shipment
  // that starts there, with the same units, on a trip of the same vehicle.
  const shipmentsById = new Map(s.shipments.map((x) => [x.id, x]));
  const successors = new Map<string, string[]>();
  for (const y of s.shipments) {
    if (!y.handoff) continue;
    const from = shipmentsById.get(y.handoff.fromShipmentId);
    const carrier = shipmentsById.get(y.handoff.carrierShipmentId);
    successors.set(y.handoff.fromShipmentId, [
      ...(successors.get(y.handoff.fromShipmentId) ?? []),
      y.id,
    ]);
    if (locations.get(y.originId)?.kind !== "hub") {
      add(
        "handoff-invalid",
        `Shipment ${y.id} is handed over at ${y.originId}, which is not a hub`,
      );
    }
    if (!from) {
      add(
        "handoff-invalid",
        `Shipment ${y.id} takes over unknown shipment ${y.handoff.fromShipmentId}`,
      );
    } else if (
      from.destinationId !== y.originId ||
      from.skuId !== y.skuId ||
      from.quantity !== y.quantity
    ) {
      add(
        "handoff-invalid",
        `Shipment ${y.id} does not take over the whole of ${from.id} at ${y.originId}`,
      );
    }
    if (!carrier || carrier.id === y.id || carrier.handoff) {
      add(
        "handoff-invalid",
        `Shipment ${y.id} has no trip to ride on (${y.handoff.carrierShipmentId})`,
      );
    } else if (carrier.vehicleId !== y.vehicleId) {
      add(
        "handoff-invalid",
        `Shipment ${y.id} is on ${y.vehicleId}, but ${carrier.id} is on ${carrier.vehicleId}`,
      );
    }
  }
  for (const [fromId, ys] of successors) {
    if (ys.length > 1) {
      add(
        "handoff-invalid",
        `Shipment ${fromId} is handed over to ${ys.length} shipments`,
      );
    }
  }

  // Shipments: references, SKU agreement, per-order totals, vehicle loads, reservations.
  const shippedPerOrder = new Map<string, number>();
  const load = new Map<string, { grams: number; litres: number }>();
  const plannedFrom = new Map<string, number>();
  for (const x of s.shipments) {
    const order = x.orderId === undefined ? undefined : orders.get(x.orderId);
    const sku = skus.get(x.skuId);
    const vehicle = vehicles.get(x.vehicleId);
    if (x.orderId !== undefined && !order)
      add("unknown-reference", `Shipment ${x.id}: unknown order ${x.orderId}`);
    // A shipment with no order is a transfer, and only a warehouse receives
    // one, or a hub where the load is handed over to another truck.
    const handedOn = successors.has(x.id);
    if (x.orderId === undefined) {
      requireKind(
        x.destinationId,
        handedOn ? ["hub"] : ["warehouse"],
        `Transfer ${x.id} destination`,
      );
    }
    if (!sku)
      add("unknown-reference", `Shipment ${x.id}: unknown SKU ${x.skuId}`);
    if (!vehicle)
      add(
        "unknown-reference",
        `Shipment ${x.id}: unknown vehicle ${x.vehicleId}`,
      );
    requireKind(x.originId, ["warehouse", "hub"], `Shipment ${x.id} origin`);
    requireKind(
      x.destinationId,
      handedOn ? ["hub"] : ["customer", "warehouse"],
      `Shipment ${x.id} destination`,
    );
    if ((x.status === "delivered") !== (x.deliveredMinute !== undefined)) {
      add(
        "shipment-state",
        `Shipment ${x.id} is ${x.status} ${x.deliveredMinute === undefined ? "without" : "with"} a delivery minute`,
      );
    }
    try {
      routeTimeline(s, x);
    } catch (err) {
      if (!(err instanceof RouteError)) throw err;
      add("route-invalid", err.message);
    }
    if (order && order.skuId !== x.skuId) {
      add(
        "sku-mismatch",
        `Shipment ${x.id} carries ${x.skuId}, order ${order.id} needs ${order.skuId}`,
      );
    }
    if (sku && vehicle && !vehicle.storageClasses.includes(sku.storageClass)) {
      add(
        "storage-incompatible",
        `${vehicle.id} cannot carry ${sku.storageClass} SKU ${sku.id}`,
      );
    }

    if (x.orderId !== undefined) {
      shippedPerOrder.set(
        x.orderId,
        (shippedPerOrder.get(x.orderId) ?? 0) + x.quantity,
      );
    }

    // Planned and in-transit shipments both occupy their vehicle.
    if (sku && x.status !== "delivered") {
      const l = load.get(x.vehicleId) ?? { grams: 0, litres: 0 };
      l.grams += x.quantity * sku.unitWeightGrams;
      l.litres += x.quantity * sku.unitVolumeLitres;
      load.set(x.vehicleId, l);
    }
    // A handed-over load is not held in stock at the hub: it comes off a truck.
    if (x.status === "planned" && !x.handoff) {
      const key = `${x.originId}/${x.skuId}`;
      plannedFrom.set(key, (plannedFrom.get(key) ?? 0) + x.quantity);
    }
  }

  // A vehicle is in one place: everything it carries follows one route and departure.
  const moving = new Map<string, string>();
  for (const x of s.shipments) {
    // A handed-over load's timing is its carrier's trip by construction.
    if (x.status !== "in-transit" || x.handoff) continue;
    const trip = `${x.departMinute}:${x.originId}:${x.route.join(",")}`;
    const seen = moving.get(x.vehicleId);
    if (seen === undefined) moving.set(x.vehicleId, trip);
    else if (seen !== trip) {
      add(
        "vehicle-route-conflict",
        `${x.vehicleId} carries in-transit shipments on different routes`,
      );
    }
  }

  for (const [orderId, shipped] of shippedPerOrder) {
    const order = orders.get(orderId);
    if (order && shipped > order.quantity) {
      add(
        "order-overcommitted",
        `Order ${orderId}: ${shipped} units shipped for ${order.quantity} ordered`,
      );
    }
  }
  for (const [vehicleId, l] of load) {
    const v = vehicles.get(vehicleId);
    if (v && (l.grams > v.capacityGrams || l.litres > v.capacityLitres)) {
      add(
        "vehicle-overloaded",
        `${vehicleId} carries ${l.grams / 1000} kg / ${l.litres} L, capacity ${v.capacityGrams / 1000} kg / ${v.capacityLitres} L`,
      );
    }
  }
  // Every planned unit must be held in reserve at its origin, so it cannot also be sold.
  for (const [key, planned] of plannedFrom) {
    const [site, skuId] = key.split("/");
    const reserved =
      s.stock.find((r) => r.warehouseId === site && r.skuId === skuId)
        ?.reserved ?? 0;
    if (planned > reserved) {
      add(
        "reservation-shortfall",
        `${site} has ${reserved} ${skuId} reserved for ${planned} planned units`,
      );
    }
  }

  // Disruptions name a known zone and known roads, and start no earlier than injected.
  const zoneIds = new Set(s.fogZones.map((z) => z.id));
  const edgeIds = new Set(s.roads.edges.map((e) => e.id));
  for (const d of s.disruptions) {
    if (!zoneIds.has(d.zoneId)) {
      add(
        "unknown-reference",
        `Disruption ${d.id}: unknown fog zone ${d.zoneId}`,
      );
    }
    for (const e of d.edgeIds) {
      if (!edgeIds.has(e)) {
        add("unknown-reference", `Disruption ${d.id}: unknown road ${e}`);
      }
    }
    if (d.startMinute < d.injectedMinute) {
      add(
        "disruption-invalid",
        `Disruption ${d.id} starts at ${d.startMinute}, before it was injected at ${d.injectedMinute}`,
      );
    }
  }

  return out;
}

/**
 * Per-SKU totals. In-transit and delivered come from shipments, so nothing is
 * counted twice. A shipment delivered to a warehouse is already in that
 * warehouse's stock, so it is not counted again as delivered.
 *
 * A load handed over at a hub is one set of units on two shipments: it counts
 * as in transit on the first (on the road, at the hub, then on the second
 * truck) until the second delivers it, and then as the second's delivery.
 */
export function summarizeInventory(s: NetworkSnapshot): InventorySummary[] {
  const warehouseIds = new Set(s.warehouses.map((w) => w.locationId));
  const handedTo = new Map(
    s.shipments
      .filter((y) => y.handoff)
      .map((y) => [y.handoff!.fromShipmentId, y]),
  );
  type X = NetworkSnapshot["shipments"][number];
  const counted = (x: X): "in-transit" | "delivered" | null => {
    const next = handedTo.get(x.id);
    if (next) {
      // Units still at the origin are reserved stock, not in transit.
      if (x.status === "planned" || next.status === "delivered") return null;
      return "in-transit";
    }
    if (x.handoff) {
      return x.status === "delivered" && !warehouseIds.has(x.destinationId)
        ? "delivered"
        : null;
    }
    if (x.status === "in-transit") return "in-transit";
    if (x.status === "delivered" && !warehouseIds.has(x.destinationId)) {
      return "delivered";
    }
    return null;
  };
  return s.skus.map((sku) => {
    const rows = s.stock.filter((r) => r.skuId === sku.id);
    const sum = (f: (r: (typeof rows)[number]) => number) =>
      rows.reduce((n, r) => n + f(r), 0);
    const moving = s.shipments.filter((x) => x.skuId === sku.id);
    const available = sum((r) => r.available);
    const reserved = sum((r) => r.reserved);
    const stored = sum((r) => r.stored);
    const inTransit = moving
      .filter((x) => counted(x) === "in-transit")
      .reduce((n, x) => n + x.quantity, 0);
    const delivered = moving
      .filter((x) => counted(x) === "delivered")
      .reduce((n, x) => n + x.quantity, 0);
    return {
      skuId: sku.id,
      available,
      reserved,
      stored,
      inTransit,
      delivered,
      total: available + reserved + stored + inTransit + delivered,
    };
  });
}
