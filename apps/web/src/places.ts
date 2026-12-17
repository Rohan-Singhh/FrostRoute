import type { NetworkSnapshot } from "../../../packages/contracts/src/index";
import {
  routeTimeline,
  vehiclePositions,
  type OrderImpact,
} from "../../../packages/engine/src/index";

/**
 * Plain-language facts about places and trucks, read from the live state:
 * the same stock ledger and shipments the engine moves, so the numbers here
 * always add up with the rest of the page.
 */

export interface PlaceDetails {
  name: string;
  /** "Warehouse", "Customer", "Transfer hub" */
  kind: string;
  lines: string[];
}

const KIND = {
  warehouse: "Warehouse",
  customer: "Customer",
  hub: "Transfer hub",
};

export function placeDetails(
  s: NetworkSnapshot,
  impacts: OrderImpact[],
  locationId: string,
  at: (minute: number) => string,
): PlaceDetails | null {
  const loc = s.locations.find((l) => l.id === locationId);
  if (!loc) return null;
  const name = (id: string) => s.locations.find((l) => l.id === id)?.name ?? id;
  const truck = (id: string) => s.vehicles.find((v) => v.id === id)?.name ?? id;
  const item = (skuId: string) =>
    (s.skus.find((k) => k.id === skuId)?.name ?? skuId)
      .split(/[,(]/)[0]!
      .trim()
      .toLowerCase();
  const lines: string[] = [];

  const warehouse = s.warehouses.find((w) => w.locationId === loc.id);
  if (warehouse) {
    for (const row of s.stock.filter((r) => r.warehouseId === loc.id)) {
      lines.push(`${row.available} units of ${item(row.skuId)} on the shelf`);
      if (row.reserved) {
        lines.push(`${row.reserved} set aside for orders not yet picked up`);
      }
      if (row.stored) lines.push(`${row.stored} stored from a diverted truck`);
    }
    const held = s.stock
      .filter((r) => r.warehouseId === loc.id)
      .reduce((n, r) => n + r.available + r.reserved + r.stored, 0);
    lines.push(`Space used: ${held} of ${warehouse.capacityUnits} units`);
  }

  for (const x of s.shipments.filter((x) => x.originId === loc.id)) {
    if (x.status === "planned") {
      lines.push(
        `${truck(x.vehicleId)} leaves at ${at(x.departMinute)} with ${x.quantity} for ${name(x.destinationId)}`,
      );
    } else {
      lines.push(
        `${truck(x.vehicleId)} left at ${at(x.departMinute)} with ${x.quantity} for ${name(x.destinationId)}`,
      );
    }
  }

  for (const order of s.orders.filter((o) => o.customerId === loc.id)) {
    const i = impacts.find((x) => x.orderId === order.id);
    lines.push(
      `Needs ${order.quantity} units of ${item(order.skuId)} by ${at(order.deadlineMinute)} (${order.deadlineType} deadline)`,
    );
    if (!i) lines.push("No delivery planned yet");
    else if (i.delivered) {
      lines.push(
        `Received ${order.quantity} at ${at(i.revisedEta)}${i.minutesLate ? `, ${i.minutesLate} min late` : ""}`,
      );
    } else {
      lines.push(
        `Expected ${at(i.revisedEta)}${i.minutesLate ? `, ${i.minutesLate} min late` : ""}`,
      );
    }
  }

  const parked = s.vehicles.filter(
    (v) =>
      v.locationId === loc.id &&
      v.status === "idle" &&
      !s.shipments.some(
        (x) => x.vehicleId === v.id && x.status !== "delivered",
      ),
  );
  for (const v of parked) lines.push(`${v.name} is parked here`);
  if (loc.kind === "hub" && !lines.length) {
    lines.push("A transfer point on the expressway. It holds no stock.");
  }

  return { name: loc.name, kind: KIND[loc.kind], lines };
}

/** What each truck is doing: "carrying 100 units for Lucknow city hospital". */
export function truckRole(
  s: NetworkSnapshot,
  vehicleId: string,
  at: (minute: number) => string,
): string {
  const name = (id: string) => s.locations.find((l) => l.id === id)?.name ?? id;
  const v = s.vehicles.find((x) => x.id === vehicleId);
  if (!v) return vehicleId;
  const moving = s.shipments.find(
    (x) => x.vehicleId === v.id && x.status === "in-transit",
  );
  if (moving) {
    return `carrying ${moving.quantity} units for ${name(moving.destinationId)}`;
  }
  const planned = s.shipments.find(
    (x) => x.vehicleId === v.id && x.status === "planned",
  );
  if (planned) {
    return `waits at ${name(planned.originId)} to leave at ${at(planned.departMinute)} with ${planned.quantity} units for ${name(planned.destinationId)}`;
  }
  const done = s.shipments.some(
    (x) => x.vehicleId === v.id && x.status === "delivered",
  );
  return done
    ? `delivered, now parked at ${name(v.locationId)}`
    : `parked at ${name(v.locationId)} with no job: a spare truck`;
}

/** What a truck's hover card shows: state, load, destination, arrival. */
export interface TruckDetails {
  name: string;
  /** "stuck at Agra warehouse", "on the road", "free at Kanpur DC" */
  state: string;
  tone: "warn" | "info" | "muted" | "ok";
  /** One line under the state: why, or until when. */
  note: string | null;
  /** Plain lines about each load on board or waiting to be loaded. */
  loads: string[];
  grams: number;
  capacityGrams: number;
  litres: number;
  capacityLitres: number;
}

export function truckDetails(
  s: NetworkSnapshot,
  impacts: OrderImpact[],
  vehicleId: string,
  minute: number,
  at: (minute: number) => string,
): TruckDetails | null {
  const v = s.vehicles.find((x) => x.id === vehicleId);
  if (!v) return null;
  const name = (id: string) =>
    s.locations.find((l) => l.id === id)?.name ??
    s.roads.junctions.find((j) => j.id === id)?.name ??
    id;
  const item = (skuId: string) =>
    (s.skus.find((k) => k.id === skuId)?.name ?? skuId)
      .split(/[,(]/)[0]!
      .trim()
      .toLowerCase();
  const p = vehiclePositions(s, minute).get(v.id);
  const aboard = s.shipments.filter(
    (x) => x.vehicleId === v.id && x.status !== "delivered",
  );
  let grams = 0;
  let litres = 0;
  const loads = aboard.map((x) => {
    const sku = s.skus.find((k) => k.id === x.skuId);
    grams += x.quantity * (sku?.unitWeightGrams ?? 0);
    litres += x.quantity * (sku?.unitVolumeLitres ?? 0);
    const eta = routeTimeline(s, x).arriveMinute;
    const impact = impacts.find((i) => i.orderId === x.orderId);
    const late =
      impact && impact.minutesLate > 0
        ? `, ${impact.minutesLate} min late`
        : "";
    return x.status === "planned"
      ? `Will carry ${x.quantity} ${item(x.skuId)} to ${name(x.destinationId)}, leaving ${at(x.departMinute)}`
      : `Carrying ${x.quantity} ${item(x.skuId)} to ${name(x.destinationId)}, arriving ${at(eta)}${late}`;
  });
  let state: string;
  let tone: TruckDetails["tone"];
  let note: string | null = null;
  if (p?.hold) {
    state = `stuck at ${name(p.hold.nodeId)}`;
    tone = "warn";
    note = `Waiting for the road to open at ${at(Math.ceil(p.hold.endMinute))}`;
  } else if (p?.stranded) {
    state = "stuck on the road";
    tone = "warn";
    note = "Its road closed while it was driving; it moves on when it reopens.";
  } else if (p?.shipmentId || aboard.some((x) => x.status === "in-transit")) {
    state = "on the road";
    tone = "info";
  } else if (aboard.length) {
    state = `waiting at ${name(p?.atNode ?? v.locationId)}`;
    tone = "muted";
  } else {
    state = `free at ${name(p?.atNode ?? v.locationId)}`;
    tone = "ok";
    note = "No job right now: it can be sent to help.";
  }
  return {
    name: v.name,
    state,
    tone,
    note,
    loads,
    grams,
    capacityGrams: v.capacityGrams,
    litres,
    capacityLitres: v.capacityLitres,
  };
}
