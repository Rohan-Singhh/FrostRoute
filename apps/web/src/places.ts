import type {
  Disruption,
  NetworkSnapshot,
} from "../../../packages/contracts/src/index";
import {
  breakdownWindow,
  routeTimeline,
  vehiclePositions,
  type OrderImpact,
} from "../../../packages/engine/src/index";
import {
  BREAKDOWNS,
  WINTER_RULES,
  eventLabel,
  fogShort,
  slowedBy,
  stopReason,
} from "./events";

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
  const name = (id: string) =>
    s.locations.find((l) => l.id === id)?.name ??
    s.roads.junctions.find((j) => j.id === id)?.name.split(",")[0] ??
    id;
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
      lines.push(`${row.available} cartons of ${item(row.skuId)} on the shelf`);
      if (row.reserved) {
        lines.push(`${row.reserved} set aside for orders not yet picked up`);
      }
      if (row.stored) lines.push(`${row.stored} stored from a diverted truck`);
    }
    const held = s.stock
      .filter((r) => r.warehouseId === loc.id)
      .reduce((n, r) => n + r.available + r.reserved + r.stored, 0);
    lines.push(`Space used: ${held} of ${warehouse.capacityUnits} cartons`);
  }

  for (const x of s.shipments.filter((x) => x.originId === loc.id)) {
    if (x.status === "planned") {
      lines.push(
        `${truck(x.vehicleId)} leaves at ${at(x.departMinute)} with ${x.quantity} cartons for ${name(x.destinationId)}`,
      );
    } else {
      lines.push(
        `${truck(x.vehicleId)} left at ${at(x.departMinute)} with ${x.quantity} cartons for ${name(x.destinationId)}`,
      );
    }
  }

  for (const order of s.orders.filter((o) => o.customerId === loc.id)) {
    const i = impacts.find((x) => x.orderId === order.id);
    lines.push(
      `Needs ${order.quantity} cartons of ${item(order.skuId)} by ${at(order.deadlineMinute)} (${order.deadlineType} deadline)`,
    );
    if (!i) lines.push("No delivery planned yet");
    else if (i.delivered) {
      lines.push(
        `Received ${order.quantity} cartons at ${at(i.revisedEta)}${i.minutesLate ? `, ${i.minutesLate} min late` : ""}`,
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

/** What each truck is doing: "carrying 100 cartons for Lucknow city hospital". */
export function truckRole(
  s: NetworkSnapshot,
  vehicleId: string,
  at: (minute: number) => string,
): string {
  const name = (id: string) =>
    s.locations.find((l) => l.id === id)?.name ??
    s.roads.junctions.find((j) => j.id === id)?.name.split(",")[0] ??
    id;
  const v = s.vehicles.find((x) => x.id === vehicleId);
  if (!v) return vehicleId;
  const moving = s.shipments.find(
    (x) => x.vehicleId === v.id && x.status === "in-transit",
  );
  if (moving) {
    return `carrying ${moving.quantity} cartons for ${name(moving.destinationId)}`;
  }
  const planned = s.shipments.find(
    (x) => x.vehicleId === v.id && x.status === "planned",
  );
  if (planned) {
    return `waits at ${name(planned.originId)} to leave at ${at(planned.departMinute)} with ${planned.quantity} cartons for ${name(planned.destinationId)}`;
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
  /**
   * "stopped by fog at Agra warehouse", "broken down at Jewar",
   * "slowed by fog", "on the road", "free at Kanpur DC"
   */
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
    s.roads.junctions.find((j) => j.id === id)?.name.split(",")[0] ??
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
      ? `Will carry ${x.quantity} cartons of ${item(x.skuId)} to ${name(x.destinationId)}, leaving ${at(x.departMinute)}`
      : `Carrying ${x.quantity} cartons of ${item(x.skuId)} to ${name(x.destinationId)}, arriving ${at(eta)}${late}`;
  });
  let state: string;
  let tone: TruckDetails["tone"];
  let note: string | null = null;
  // When a breakdown really holds the truck: it may get there late.
  const breakdowns = s.disruptions
    .filter((d) => d.kind === "breakdown" && d.vehicleId === v.id)
    .map((d) => ({ d, w: breakdownWindow(s, d) }));
  const broken = breakdowns.find(
    ({ w }) => w && w.startMinute <= minute && minute < w.endMinute,
  );
  // A truck left by the road once its load was taken, after its repair.
  const leftAt = s.disruptions.find(
    (d) =>
      d.kind === "breakdown" &&
      d.vehicleId === v.id &&
      d.nodeId === v.locationId &&
      !aboard.length,
  );
  if (broken) {
    state = `broken down at ${name(broken.d.nodeId ?? v.locationId)}`;
    tone = "warn";
    const cause = causeWords(broken.d);
    note = `${cause[0]!.toUpperCase()}${cause.slice(1)}. Expected to be repaired by ${at(Math.ceil(broken.w!.endMinute - 1e-6))}.`;
  } else if (leftAt && !p?.shipmentId) {
    const w = breakdownWindow(s, leftAt);
    const fixed = !w || minute >= w.endMinute;
    state = fixed
      ? `repaired at ${name(v.locationId)}`
      : `broken down at ${name(v.locationId)}`;
    tone = fixed ? "muted" : "warn";
    note = fixed
      ? "Its load went on in a relief truck. Its run back to base is not part of the plan."
      : `Its load was moved to a relief truck. Expected to be fixed by ${at(Math.ceil((w?.endMinute ?? leftAt.endMinute) - 1e-6))}.`;
  } else if (p?.hold && !p.hold.disruptionId) {
    state = `waiting at ${name(p.hold.nodeId)}`;
    tone = "info";
    note = `Loading or handing over cartons until ${at(Math.ceil(p.hold.endMinute))}`;
  } else if (p?.hold) {
    const by = s.disruptions.find((d) => d.id === p.hold!.disruptionId);
    tone = "warn";
    if (by?.kind === "breakdown") {
      state = `broken down at ${name(p.hold.nodeId)}`;
      note = `Stopped: ${causeWords(by)}. Expected to be repaired by ${at(Math.ceil(p.hold.endMinute - 1e-6))}.`;
    } else {
      state = `stopped by ${by?.kind === "accident" ? "a pile-up" : "fog"} at ${name(p.hold.nodeId)}`;
      note = `The road ahead is closed. Waiting for it to reopen at ${at(Math.ceil(p.hold.endMinute))}.`;
    }
  } else if (p?.stranded) {
    const closure = closedBy(s, p.edgeId, minute);
    state = `stopped on the road by ${closure?.kind === "accident" ? "a pile-up" : "fog"}`;
    tone = "warn";
    note = `Its road closed while it was driving; it moves on when the road reopens${closure ? ` at ${at(Math.ceil(closure.endMinute))}` : ""}.`;
  } else if (p?.shipmentId || aboard.some((x) => x.status === "in-transit")) {
    state = "on the road";
    tone = "info";
    // Fog or a limit slowing it now, or a repair just behind it. A
    // breakdown ahead is not known (knownAt), so it is never mentioned.
    const slowing = p?.edgeId ? slowingOn(s, p.edgeId, minute) : [];
    const done = breakdowns.find(({ w }) => w && minute >= w.endMinute);
    const hhmm = (m: number) => at(m).replace(/ .*$/, "");
    if (slowing.length) {
      state = slowedBy(slowing).toLowerCase();
      tone = "warn";
      note = slowNote(slowing, hhmm);
    } else if (done) {
      note = `${eventLabel(s, done.d, minute, hhmm).tag}.`;
    }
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

/** A breakdown's cause in lower case: "tyre burst". */
const causeWords = (d: Disruption | undefined) =>
  d?.cause ? BREAKDOWNS.causes[d.cause].label.toLowerCase() : "breakdown";

/** Slowdowns in force on a road at a minute: fog or a speed limit. */
function slowingOn(
  s: NetworkSnapshot,
  edgeId: string,
  minute: number,
): Disruption[] {
  return s.disruptions.filter(
    (d) =>
      d.effect.type === "slowdown" &&
      d.edgeIds.includes(edgeId) &&
      d.startMinute <= minute &&
      minute < d.endMinute,
  );
}

/** The closure in force on a road at a minute, if any. */
function closedBy(
  s: NetworkSnapshot,
  edgeId: string | null | undefined,
  minute: number,
): Disruption | undefined {
  return s.disruptions.find(
    (d) =>
      d.effect.type === "closure" &&
      d.kind !== "breakdown" &&
      edgeId != null &&
      d.edgeIds.includes(edgeId) &&
      d.startMinute <= minute &&
      minute < d.endMinute,
  );
}

/** "Speed limit 50 km/h", from the rule a speed-limit event applies. */
const limitText = (d: Disruption) => {
  const rule = WINTER_RULES.rules.find((r) => r.id === d.ruleId);
  return rule ? `Speed limit ${rule.limitKmh} km/h` : "Speed limit";
};

/** What slows a truck now: "Thick fog (40%) until 12:00. Speed limit 50 km/h." */
function slowNote(
  slowing: readonly Disruption[],
  hhmm: (minute: number) => string,
): string {
  return slowing
    .map((d) =>
      d.kind === "speed-limit"
        ? `${limitText(d)}.`
        : d.effect.type === "slowdown"
          ? `${fogShort(d.effect.speedPercent)} until ${hhmm(d.endMinute)}.`
          : "",
    )
    .filter(Boolean)
    .join(" ");
}

/**
 * Why a truck stands still at a minute, by cause, for the figures:
 * broken down, or stopped by fog or a pile-up. Null when it is driving,
 * loading, parked or done.
 */
export function stoppedBy(
  s: NetworkSnapshot,
  vehicleId: string,
  minute: number,
): "breakdown" | "fog" | "pile-up" | null {
  const broken = s.disruptions.some((d) => {
    if (d.kind !== "breakdown" || d.vehicleId !== vehicleId) return false;
    const w = breakdownWindow(s, d);
    return w !== null && w.startMinute <= minute && minute < w.endMinute;
  });
  if (broken) return "breakdown";
  const p = vehiclePositions(s, minute).get(vehicleId);
  if (!p) return null;
  const d = p.hold?.disruptionId
    ? s.disruptions.find((x) => x.id === p.hold!.disruptionId)
    : p.stranded
      ? closedBy(s, p.edgeId, minute)
      : undefined;
  if (!d) return p.stranded ? "fog" : null;
  if (d.kind === "breakdown") return "breakdown";
  return d.kind === "accident" ? "pile-up" : "fog";
}

/** Why a truck holds at a node, in plain words. */
function holdWhy(
  s: NetworkSnapshot,
  disruptionId: string | null,
  collect: { shipmentId: string } | undefined,
): string {
  const d = s.disruptions.find((r) => r.id === disruptionId);
  if (!d) {
    return collect ? "waiting for the load" : "waiting for its plan to start";
  }
  if (d.kind === "breakdown") {
    return `${causeWords(d)}. It stands here until a mechanic repairs it`;
  }
  if (d.kind === "accident") return "a pile-up has closed the road ahead";
  return "the road ahead is closed by fog";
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
  /** What the trip does with its load, in a few words. */
  role: string;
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
    s.roads.junctions.find((j) => j.id === id)?.name.split(",")[0] ??
    id;
  const isPlace = (id: string) => s.locations.some((l) => l.id === id);
  const truck = s.vehicles.find((v) => v.id === x.vehicleId)?.name ?? "Truck";
  const origin = t.legs[0]?.fromNode ?? x.originId;
  const truckOf = (shipmentId: string) => {
    const y = s.shipments.find((sh) => sh.id === shipmentId);
    return s.vehicles.find((v) => v.id === y?.vehicleId)?.name ?? "the truck";
  };
  /** What a trip does where it ends. */
  const arrival = (y: (typeof s.shipments)[number]) => {
    const sku = s.skus.find((k) => k.id === y.skuId)?.name ?? "";
    const item = sku.split(/[,(]/)[0]!.trim().toLowerCase();
    const load = `${y.quantity} cartons${item ? ` of ${item}` : ""}`;
    const takenOn = s.shipments.find((z) => z.handoff?.fromShipmentId === y.id);
    return takenOn
      ? `Stops at ${name(y.destinationId)} with its ${y.quantity} cartons, for ${truckOf(takenOn.id)} to take on`
      : !isPlace(y.destinationId)
        ? `Stops at ${name(y.destinationId)} with its ${y.quantity} cartons, waiting for the relief truck`
        : y.receiveAs === "stored"
          ? `Drops its ${y.quantity} cartons at ${name(y.destinationId)}, where they are stored`
          : y.collect && y.orderId === undefined
            ? `Brings the ${y.quantity} cartons back to ${name(y.destinationId)}, where they go back on the shelf`
            : `Delivers ${load} to ${name(y.destinationId)}`;
  };
  // A load handed over at a hub rides on its carrier's trip: the carrier and
  // the handed-over load tell the handover, and the drop, in the same words,
  // so a truck carrying both shows each step once (see oncePerTruck).
  const carrierId = x.handoff?.carrierShipmentId ?? x.id;
  const handovers = s.shipments.filter(
    (y) => y.handoff?.carrierShipmentId === carrierId,
  );
  const handoverAt = (nodeId: string) =>
    handovers.find((y) => y.originId === nodeId);
  const dropAt = (nodeId: string) =>
    handovers.find((y) => y.id !== x.id && y.destinationId === nodeId);
  const steps: JourneyStep[] =
    x.handoff && t.holds.some((h) => !h.disruptionId && handoverAt(h.nodeId))
      ? []
      : [
          {
            minute: t.departMinute,
            text: x.collect
              ? `Leaves ${name(origin)} empty, to collect a load`
              : `Leaves ${name(origin)}`,
          },
        ];
  for (const h of t.holds) {
    const d = s.disruptions.find((r) => r.id === h.disruptionId);
    const why = holdWhy(s, h.disruptionId, x.collect);
    const handover = h.disruptionId ? undefined : handoverAt(h.nodeId);
    if (handover) {
      const from = truckOf(handover.handoff!.fromShipmentId);
      const across = s.shipments
        .find((y) => y.id === carrierId)
        ?.notBefore?.find(
          (n) => n.handover?.shipmentId === handover.handoff!.fromShipmentId,
        )?.handover?.minutes;
      steps.push({
        minute: h.startMinute,
        text: `Reaches ${from} at ${name(h.nodeId)}`,
      });
      steps.push({
        minute: Math.max(h.startMinute, h.endMinute - (across ?? 0)),
        text: `${from}'s ${handover.quantity} cartons are moved across by hand, and the e-way bill is updated to this truck`,
      });
      steps.push({
        minute: h.endMinute,
        text: `Loaded. Drives on from ${name(h.nodeId)}`,
      });
    } else if (d?.kind === "breakdown") {
      steps.push({
        minute: h.startMinute,
        text: `Breaks down at ${name(h.nodeId)}: ${why}`,
      });
      steps.push({
        minute: h.endMinute,
        text: `Repaired. Drives on from ${name(h.nodeId)}`,
      });
    } else if (!h.disruptionId && x.collect) {
      const moving = Math.max(h.startMinute, h.endMinute - x.collect.minutes);
      steps.push({
        minute: h.startMinute,
        text: `Reaches ${truckOf(x.collect.shipmentId)} at ${name(h.nodeId)}`,
      });
      steps.push({
        minute: moving,
        text: `The ${x.quantity} cartons are moved across by hand, and the e-way bill is updated to this truck`,
      });
      steps.push({
        minute: h.endMinute,
        text: `Loaded. Drives on from ${name(h.nodeId)}`,
      });
    } else {
      steps.push({
        minute: h.startMinute,
        text: `Stops at ${name(h.nodeId)}: ${why}`,
      });
      steps.push({
        minute: h.endMinute,
        text: h.disruptionId
          ? `The road reopens. Drives on from ${name(h.nodeId)}`
          : `Drives on from ${name(h.nodeId)}`,
      });
    }
  }
  // Fog or a speed limit that slows the trip: the first stretch driven
  // while it is on.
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
        text:
          d.kind === "speed-limit"
            ? `Slowed by the speed limit after ${name(leg.fromNode)} (${limitText(d).replace(/^Speed limit /, "")})`
            : `Slowed by ${fogShort(d.effect.speedPercent).toLowerCase()} after ${name(leg.fromNode)}`,
      });
    }
  }
  // Places and named towns on the way ("Moradabad, NH9" reads as Moradabad).
  for (const l of t.legs.slice(0, -1)) {
    if (t.holds.some((h) => h.nodeId === l.toNode)) continue;
    // A carrier stops to drop a handed-over load: worded as that load's own
    // delivery step, so it shows once.
    const drop = dropAt(l.toNode);
    if (drop) {
      steps.push({ minute: l.endMinute, text: arrival(drop) });
      continue;
    }
    const town = isPlace(l.toNode)
      ? name(l.toNode)
      : s.roads.junctions.find((j) => j.id === l.toNode)?.name.split(",")[0];
    if (town) steps.push({ minute: l.endMinute, text: `Passes ${town}` });
  }
  steps.push({ minute: t.arriveMinute, text: arrival(x) });
  steps.sort((a, b) => a.minute - b.minute);
  return {
    shipmentId: x.id,
    vehicleId: x.vehicleId,
    truck,
    route: `${name(origin)} → ${name(x.destinationId)}`,
    delivers: Boolean(x.orderId) && x.receiveAs !== "stored",
    role: s.shipments.some((z) => z.handoff?.fromShipmentId === x.id)
      ? "Hands its load over"
      : !isPlace(x.destinationId)
        ? "Waits at the breakdown with the load"
        : x.orderId
          ? "Delivers the order"
          : x.collect
            ? "Brings the stuck load back"
            : "Takes the load to storage",
    orderId: x.orderId ?? null,
    departMinute: t.departMinute,
    arriveMinute: t.arriveMinute,
    steps,
  };
}

/**
 * A truck carrying two trips at once (its own load and one handed over to
 * it) passes the same places at the same minutes: each step once per truck,
 * in order. A step kept once completes an order if either copy did.
 */
export function oncePerTruck<
  T extends {
    minute: number;
    text: string;
    truck: string | null;
    final: boolean;
  },
>(rows: readonly T[]): T[] {
  const out: T[] = [];
  const seen = new Map<string, number>();
  for (const r of rows) {
    const key = r.truck === null ? null : `${r.truck}|${r.minute}|${r.text}`;
    const at = key === null ? undefined : seen.get(key);
    if (at === undefined) {
      if (key !== null) seen.set(key, out.length);
      out.push(r);
    } else if (r.final && !out[at]!.final) {
      out[at] = { ...out[at]!, final: true };
    }
  }
  return out;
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
    const d = s.disruptions.find((r) => r.id === hold.disruptionId);
    return {
      ...base,
      status: "held",
      label:
        !hold.disruptionId && x.collect
          ? `Loading the cartons at ${name(hold.nodeId)}`
          : !hold.disruptionId
            ? `Waiting at ${name(hold.nodeId)}`
            : d?.kind === "breakdown"
              ? `Stopped: ${causeWords(d)}`
              : stopReason(s, hold.disruptionId, false),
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
    const closure = closedBy(s, leg.edge.id, minute);
    return {
      ...base,
      status: "stranded",
      label: `Stopped on the road: closed by ${closure?.kind === "accident" ? "a pile-up" : "fog"}`,
      speedKmh: 0,
      kmDone: metres / 1000,
    };
  }
  const slowed = speedKmh < freeKmh - 1;
  return {
    ...base,
    status: slowed ? "slowed" : "driving",
    label: slowed
      ? `${slowedBy(slowingOn(s, leg.edge.id, minute))}: ${speedKmh} km/h (normally ${freeKmh})`
      : `Driving at ${speedKmh} km/h`,
    speedKmh,
    kmDone: metres / 1000,
  };
}
