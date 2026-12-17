import type { NetworkSnapshot, Shipment } from "../../contracts/src/index";
import { routeTimeline } from "./movement";

/**
 * Moves a snapshot forward to a simulation minute. Transitions are driven by
 * status, not by elapsed time, so applying the same minute twice changes
 * nothing: a departure or arrival happens exactly once. Pure: returns a new
 * snapshot and never mutates its input.
 */

export interface MovementEvent {
  kind: "departed" | "arrived";
  /** Scheduled minute, independent of when the advance runs. */
  minute: number;
  shipmentId: string;
  vehicleId: string;
  locationId: string;
}

export interface Advance {
  snapshot: NetworkSnapshot;
  events: MovementEvent[];
}

const KIND_ORDER = { arrived: 0, departed: 1 } as const;

export function advanceTo(input: NetworkSnapshot, minute: number): Advance {
  const s = structuredClone(input);
  const due: MovementEvent[] = [];

  for (const x of s.shipments) {
    if (x.status === "delivered") continue;
    const timeline = routeTimeline(s, x);
    // A load handed over at a hub leaves when its carrier does.
    const departs = x.handoff
      ? Math.max(
          x.departMinute,
          Math.ceil(timeline.legs[0]!.startMinute - 1e-6),
        )
      : x.departMinute;
    if (x.status === "planned" && departs <= minute) {
      due.push(event("departed", departs, x, x.originId));
    }
    if (timeline.arriveMinute <= minute) {
      due.push(event("arrived", timeline.arriveMinute, x, x.destinationId));
    }
  }

  // Deterministic order: by minute, arrivals before departures, then by ID.
  due.sort(
    (a, b) =>
      a.minute - b.minute ||
      KIND_ORDER[a.kind] - KIND_ORDER[b.kind] ||
      a.shipmentId.localeCompare(b.shipmentId),
  );

  for (const e of due) {
    const x = s.shipments.find((sh) => sh.id === e.shipmentId)!;
    if (e.kind === "departed") depart(s, x);
    else arrive(s, x, e.minute);
  }
  return { snapshot: s, events: due };
}

function event(
  kind: MovementEvent["kind"],
  minute: number,
  x: Shipment,
  locationId: string,
): MovementEvent {
  return { kind, minute, shipmentId: x.id, vehicleId: x.vehicleId, locationId };
}

/**
 * Reserved units leave the origin and go on the vehicle. A relief trip
 * leaves empty: its units are collected on the way.
 */
function depart(s: NetworkSnapshot, x: Shipment) {
  const row = x.collect
    ? undefined
    : s.stock.find((r) => r.warehouseId === x.originId && r.skuId === x.skuId);
  if (row) {
    if (row.reserved < x.quantity) {
      throw new Error(
        `${x.id}: ${x.originId} has ${row.reserved} reserved for ${x.quantity} departing`,
      );
    }
    row.reserved -= x.quantity;
  }
  x.status = "in-transit";
  const vehicle = s.vehicles.find((v) => v.id === x.vehicleId);
  if (vehicle) {
    vehicle.status = "en-route";
    vehicle.locationId = x.originId;
  }
}

/**
 * Units reach the destination: a customer takes delivery, a warehouse adds
 * them to stock (available, or stored for a diverted load). At a hub the
 * units wait for the truck they are handed over to, so no stock changes.
 */
function arrive(s: NetworkSnapshot, x: Shipment, minute: number) {
  x.status = "delivered";
  x.deliveredMinute = minute;
  const isWarehouse = s.warehouses.some(
    (w) => w.locationId === x.destinationId,
  );
  if (isWarehouse) {
    const state = x.receiveAs ?? "available";
    let row = s.stock.find(
      (r) => r.warehouseId === x.destinationId && r.skuId === x.skuId,
    );
    if (!row) {
      row = {
        warehouseId: x.destinationId,
        skuId: x.skuId,
        available: 0,
        reserved: 0,
        stored: 0,
      };
      s.stock.push(row);
    }
    row[state] += x.quantity;
  }
  const vehicle = s.vehicles.find((v) => v.id === x.vehicleId);
  if (vehicle) {
    vehicle.locationId = x.destinationId;
    const stillMoving = s.shipments.some(
      (other) =>
        other.vehicleId === vehicle.id && other.status === "in-transit",
    );
    vehicle.status = stillMoving ? "en-route" : "idle";
  }
}

/** Minute each undelivered shipment will arrive if nothing changes. */
export function arrivalMinutes(s: NetworkSnapshot): Map<string, number> {
  const out = new Map<string, number>();
  for (const x of s.shipments) {
    out.set(x.id, x.deliveredMinute ?? routeTimeline(s, x).arriveMinute);
  }
  return out;
}
