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
  /** The trip it is driving now: speed, distance, next stop. */
  trip: TripNow | null;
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
  const driving =
    p?.shipmentId ?? aboard.find((x) => x.status === "in-transit")?.id ?? null;
  return {
    name: v.name,
    state,
    tone,
    note,
    trip: driving ? tripNow(s, driving, minute) : null,
    loads,
    grams,
    capacityGrams: v.capacityGrams,
    litres,
    capacityLitres: v.capacityLitres,
  };
}

/** One moment of a truck's trip, in plain words. */
export interface JourneyStep {
  minute: number;
  text: string;
}

export interface Journey {
  shipmentId: string;
  vehicleId: string;
  truck: string;
  /** "Kanpur DC → Lucknow city hospital" */
  route: string;
  /** Does this trip deliver an order (rather than move a load to storage)? */
  delivers: boolean;
  orderId: string | null;
  departMinute: number;
  arriveMinute: number;
  steps: JourneyStep[];
}

/**
 * A shipment's trip as timed steps: leaving, waiting for a closed road,
 * driving slowly through fog, passing named places and arriving. Times come
 * from the engine's timeline under the run's disruptions, so they match the
 * map and the arrival the approval promised.
 */
export function journey(
  s: NetworkSnapshot,
  shipmentId: string,
): Journey | null {
  const x = s.shipments.find((sh) => sh.id === shipmentId);
  if (!x) return null;
  let t;
  try {
    t = routeTimeline(s, x);
  } catch {
    return null;
  }
  const name = (id: string) =>
    s.locations.find((l) => l.id === id)?.name ??
    s.roads.junctions.find((j) => j.id === id)?.name ??
    id;
  const isPlace = (id: string) => s.locations.some((l) => l.id === id);
  const truck = s.vehicles.find((v) => v.id === x.vehicleId)?.name ?? "Truck";
  const origin = t.legs[0]?.fromNode ?? x.originId;
  const steps: JourneyStep[] = [
    { minute: t.departMinute, text: `Leaves ${name(origin)}` },
  ];
  for (const h of t.holds) {
    steps.push({
      minute: h.startMinute,
      text: `Stops at ${name(h.nodeId)}: the road ahead is closed by fog`,
    });
    steps.push({
      minute: h.endMinute,
      text: `The road opens. Drives on from ${name(h.nodeId)}`,
    });
  }
  // Fog that slows the trip: the first stretch driven while it is on.
  for (const d of s.disruptions) {
    if (d.effect.type !== "slowdown" || !t.disruptionIds.includes(d.id)) {
      continue;
    }
    const leg = t.legs.find(
      (l) =>
        d.edgeIds.includes(l.edge.id) &&
        l.endMinute > d.startMinute &&
        l.startMinute < d.endMinute,
    );
    if (leg) {
      steps.push({
        minute: Math.max(leg.startMinute, d.startMinute),
        text: `Slows down in thick fog after ${name(leg.fromNode)} (${d.effect.speedPercent}% speed)`,
      });
    }
  }
  // Places and named towns on the way ("Moradabad, NH9" reads as Moradabad).
  for (const l of t.legs.slice(0, -1)) {
    if (t.holds.some((h) => h.nodeId === l.toNode)) continue;
    const town = isPlace(l.toNode)
      ? name(l.toNode)
      : s.roads.junctions.find((j) => j.id === l.toNode)?.name.split(",")[0];
    if (town) steps.push({ minute: l.endMinute, text: `Passes ${town}` });
  }
  const sku = s.skus.find((k) => k.id === x.skuId)?.name ?? "";
  const item = sku.split(/[,(]/)[0]!.trim().toLowerCase() || "cartons";
  steps.push({
    minute: t.arriveMinute,
    text:
      x.receiveAs === "stored"
        ? `Drops its ${x.quantity} ${item} at ${name(x.destinationId)}, where they are stored`
        : `Delivers ${x.quantity} ${item} to ${name(x.destinationId)}`,
  });
  steps.sort((a, b) => a.minute - b.minute);
  return {
    shipmentId: x.id,
    vehicleId: x.vehicleId,
    truck,
    route: `${name(origin)} → ${name(x.destinationId)}`,
    delivers: Boolean(x.orderId) && x.receiveAs !== "stored",
    orderId: x.orderId ?? null,
    departMinute: t.departMinute,
    arriveMinute: t.arriveMinute,
    steps,
  };
}

/** Where a trip stands at a minute, as a fleet tracker would show it. */
export interface TripNow {
  status: "not-left" | "driving" | "slowed" | "held" | "stranded" | "arrived";
  /** Plain words: "Driving at 58 km/h", "Stopped: road closed ahead". */
  label: string;
  speedKmh: number;
  kmDone: number;
  kmTotal: number;
  /** The next named place on the route and when the truck reaches it. */
  next: { name: string; minute: number } | null;
}

/**
 * A trip's live reading: speed on the stretch it is driving (slower in fog),
 * distance done and left, and the next named place. All from the engine's
 * timeline, so it agrees with the map and the arrival time.
 */
export function tripNow(
  s: NetworkSnapshot,
  shipmentId: string,
  minute: number,
): TripNow | null {
  const x = s.shipments.find((sh) => sh.id === shipmentId);
  if (!x) return null;
  let t;
  try {
    t = routeTimeline(s, x);
  } catch {
    return null;
  }
  const name = (id: string) =>
    s.locations.find((l) => l.id === id)?.name ??
    s.roads.junctions.find((j) => j.id === id)?.name.split(",")[0] ??
    id;
  const kmTotal =
    t.legs.reduce((sum, l) => sum + l.edge.lengthMetres, 0) / 1000;
  const named = (id: string) =>
    s.locations.some((l) => l.id === id) ||
    s.roads.junctions.some((j) => j.id === id);
  const upcoming = t.legs.find((l) => l.endMinute > minute && named(l.toNode));
  const next = upcoming
    ? { name: name(upcoming.toNode), minute: Math.ceil(upcoming.endMinute) }
    : null;
  const base = { kmTotal, next };

  if (minute < t.departMinute) {
    return {
      ...base,
      status: "not-left",
      label: "Loading, not left yet",
      speedKmh: 0,
      kmDone: 0,
    };
  }
  if (minute >= t.arriveExact) {
    return {
      ...base,
      next: null,
      status: "arrived",
      label: `Arrived at ${name(x.destinationId)}`,
      speedKmh: 0,
      kmDone: kmTotal,
    };
  }
  let metres = 0;
  for (const l of t.legs) {
    if (l.endMinute <= minute) metres += l.edge.lengthMetres;
  }
  const hold = t.holds.find(
    (h) => h.startMinute <= minute && minute < h.endMinute,
  );
  if (hold) {
    return {
      ...base,
      status: "held",
      label: `Stopped at ${name(hold.nodeId)}: road closed ahead`,
      speedKmh: 0,
      kmDone: metres / 1000,
    };
  }
  const leg = t.legs.find(
    (l) => l.startMinute <= minute && minute < l.endMinute,
  );
  if (!leg) {
    return {
      ...base,
      status: "held",
      label: "Stopped",
      speedKmh: 0,
      kmDone: metres / 1000,
    };
  }
  const piece =
    leg.pieces.find((p) => minute < p.endMinute) ?? leg.pieces.at(-1)!;
  const span = piece.endMinute - piece.startMinute;
  const share = span > 0 ? (minute - piece.startMinute) / span : 1;
  const progress =
    piece.fromProgress + (piece.toProgress - piece.fromProgress) * share;
  metres += leg.edge.lengthMetres * progress;
  const moved = (piece.toProgress - piece.fromProgress) * leg.edge.lengthMetres;
  const speedKmh = span > 0 ? Math.round(moved / 1000 / (span / 60)) : 0;
  const freeKmh = Math.round(
    leg.edge.lengthMetres / 1000 / (leg.edge.travelMinutes / 60),
  );
  if (moved === 0) {
    return {
      ...base,
      status: "stranded",
      label: "Stopped on the road: closed by fog",
      speedKmh: 0,
      kmDone: metres / 1000,
    };
  }
  const slowed = speedKmh < freeKmh - 1;
  return {
    ...base,
    status: slowed ? "slowed" : "driving",
    label: slowed
      ? `Driving at ${speedKmh} km/h in fog (normally ${freeKmh})`
      : `Driving at ${speedKmh} km/h`,
    speedKmh,
    kmDone: metres / 1000,
  };
}
