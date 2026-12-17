import type {
  InventorySummary,
  NetworkSnapshot,
} from "../../contracts/src/index";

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
    | "sku-mismatch";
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
    ["location", s.locations.map((l) => l.id)],
    ["warehouse", s.warehouses.map((w) => w.locationId)],
    ["SKU", s.skus.map((k) => k.id)],
    ["vehicle", s.vehicles.map((v) => v.id)],
    ["order", s.orders.map((o) => o.id)],
    ["shipment", s.shipments.map((x) => x.id)],
    ["stock row", s.stock.map((r) => `${r.warehouseId}/${r.skuId}`)],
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

  // Shipments: references, SKU agreement, per-order totals, vehicle loads, reservations.
  const shippedPerOrder = new Map<string, number>();
  const load = new Map<string, { grams: number; litres: number }>();
  const plannedFrom = new Map<string, number>();
  for (const x of s.shipments) {
    const order = orders.get(x.orderId);
    const sku = skus.get(x.skuId);
    const vehicle = vehicles.get(x.vehicleId);
    if (!order)
      add("unknown-reference", `Shipment ${x.id}: unknown order ${x.orderId}`);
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
      ["customer", "warehouse", "hub"],
      `Shipment ${x.id} destination`,
    );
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

    shippedPerOrder.set(
      x.orderId,
      (shippedPerOrder.get(x.orderId) ?? 0) + x.quantity,
    );

    // Planned and in-transit shipments both occupy their vehicle.
    if (sku && x.status !== "delivered") {
      const l = load.get(x.vehicleId) ?? { grams: 0, litres: 0 };
      l.grams += x.quantity * sku.unitWeightGrams;
      l.litres += x.quantity * sku.unitVolumeLitres;
      load.set(x.vehicleId, l);
    }
    if (x.status === "planned") {
      const key = `${x.originId}/${x.skuId}`;
      plannedFrom.set(key, (plannedFrom.get(key) ?? 0) + x.quantity);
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

  return out;
}

/** Per-SKU totals. In-transit and delivered come from shipments, so nothing is counted twice. */
export function summarizeInventory(s: NetworkSnapshot): InventorySummary[] {
  return s.skus.map((sku) => {
    const rows = s.stock.filter((r) => r.skuId === sku.id);
    const sum = (f: (r: (typeof rows)[number]) => number) =>
      rows.reduce((n, r) => n + f(r), 0);
    const moving = s.shipments.filter((x) => x.skuId === sku.id);
    const available = sum((r) => r.available);
    const reserved = sum((r) => r.reserved);
    const stored = sum((r) => r.stored);
    const inTransit = moving
      .filter((x) => x.status === "in-transit")
      .reduce((n, x) => n + x.quantity, 0);
    const delivered = moving
      .filter((x) => x.status === "delivered")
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
