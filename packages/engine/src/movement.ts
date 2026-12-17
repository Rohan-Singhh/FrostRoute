import type {
  Disruption,
  NetworkSnapshot,
  RoadEdge,
  Shipment,
} from "../../contracts/src/index";

/**
 * Where vehicles are along their routes. Pure and deterministic: the same
 * snapshot and minute always give the same position and arrival time.
 *
 * Disruptions change speed over time windows. A road's speed factor is 1
 * normally, speedPercent/100 under a fog slowdown and 0 under a closure; the
 * lowest factor applies when windows overlap. A vehicle never enters a closed
 * road: it waits at the last permitted holding point before it (or at the
 * road's entry if there is none). A vehicle already on a road when it closes
 * is stranded there until the closure ends.
 */

export type LngLat = [number, number];

/** A stretch of a leg at one constant speed: progress moves from fromProgress to toProgress. */
export interface Piece {
  startMinute: number;
  endMinute: number;
  fromProgress: number;
  toProgress: number;
}

/** One edge as driven: oriented from the node the vehicle enters it at. */
export interface Leg {
  edge: RoadEdge;
  fromNode: string;
  toNode: string;
  /** Edge geometry in driving order. */
  coordinates: LngLat[];
  /** Minute the vehicle enters the road. */
  startMinute: number;
  /** Minute it leaves the road. Fractional under slowdowns. */
  endMinute: number;
  pieces: Piece[];
}

/** Time spent waiting at a node because a road ahead is closed. */
export interface Hold {
  nodeId: string;
  lngLat: LngLat;
  startMinute: number;
  endMinute: number;
  /** Is the node a place a loaded truck may wait (warehouse, hub or truck stop)? */
  permitted: boolean;
  /** The fog that caused it, or null for a hold a plan set (shipment.notBefore). */
  disruptionId: string | null;
}

export interface Timeline {
  legs: Leg[];
  holds: Hold[];
  departMinute: number;
  /** Exact arrival, fractional under slowdowns. */
  arriveExact: number;
  /** Arrival rounded up to a whole minute: the minute delivery is recorded. */
  arriveMinute: number;
  /** Disruptions that slowed, held or stranded this trip. */
  disruptionIds: string[];
}

export class RouteError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RouteError";
  }
}

/** Coordinates of every road node: locations and junctions. */
export function nodePositions(s: NetworkSnapshot): Map<string, LngLat> {
  const out = new Map<string, LngLat>();
  for (const l of s.locations) out.set(l.id, [l.lng, l.lat]);
  for (const j of s.roads.junctions) out.set(j.id, [j.lng, j.lat]);
  return out;
}

/** Warehouses, hubs and truck-stop junctions. Customers' gates and other junctions are not. */
export function holdingPermitted(s: NetworkSnapshot, nodeId: string): boolean {
  const location = s.locations.find((l) => l.id === nodeId);
  if (location) return location.kind !== "customer";
  return s.roads.junctions.find((j) => j.id === nodeId)?.truckStop ?? false;
}

interface Window {
  id: string;
  startMinute: number;
  endMinute: number;
  factor: number;
  injectedMinute: number;
}

/** Speed windows that apply to one road. */
export function edgeWindows(
  edgeId: string,
  disruptions: readonly Disruption[],
): Window[] {
  return disruptions
    .filter((d) => d.edgeIds.includes(edgeId))
    .map((d) => ({
      id: d.id,
      startMinute: d.startMinute,
      endMinute: d.endMinute,
      factor: d.effect.type === "closure" ? 0 : d.effect.speedPercent / 100,
      injectedMinute: d.injectedMinute,
    }));
}

/** Lowest factor in force at minute t, and the window that set it. */
function factorAt(windows: Window[], t: number) {
  let factor = 1;
  let id: string | null = null;
  for (const w of windows) {
    if (w.startMinute <= t && t < w.endMinute && w.factor < factor) {
      factor = w.factor;
      id = w.id;
    }
  }
  return { factor, id };
}

/** The next minute after t at which any window starts or ends. */
function nextBreak(windows: Window[], t: number): number {
  let next = Infinity;
  for (const w of windows) {
    if (w.startMinute > t) next = Math.min(next, w.startMinute);
    if (w.endMinute > t) next = Math.min(next, w.endMinute);
  }
  return next;
}

/** A closure in force at minute t, latest-ending first. */
function closureAt(windows: Window[], t: number): Window | null {
  let found: Window | null = null;
  for (const w of windows) {
    if (w.factor === 0 && w.startMinute <= t && t < w.endMinute) {
      if (!found || w.endMinute > found.endMinute) found = w;
    }
  }
  return found;
}

/** Drives one road from minute t. Returns its pieces, exit minute and the windows that slowed it. */
function drive(edge: RoadEdge, windows: Window[], t: number) {
  const pieces: Piece[] = [];
  const touched = new Set<string>();
  let p = 0;
  while (p < 1) {
    const { factor, id } = factorAt(windows, t);
    if (id) touched.add(id);
    const next = nextBreak(windows, t);
    if (factor === 0) {
      // Stranded: no progress until the window ends (closures always end).
      pieces.push({
        startMinute: t,
        endMinute: next,
        fromProgress: p,
        toProgress: p,
      });
      t = next;
      continue;
    }
    const need = ((1 - p) * edge.travelMinutes) / factor;
    if (t + need <= next) {
      pieces.push({
        startMinute: t,
        endMinute: t + need,
        fromProgress: p,
        toProgress: 1,
      });
      t += need;
      p = 1;
    } else {
      const to = p + ((next - t) * factor) / edge.travelMinutes;
      pieces.push({
        startMinute: t,
        endMinute: next,
        fromProgress: p,
        toProgress: to,
      });
      p = to;
      t = next;
    }
  }
  return { pieces, exit: t, touched };
}

type Oriented = Omit<Leg, "startMinute" | "endMinute" | "pieces"> & {
  windows: Window[];
};

function orient(
  s: NetworkSnapshot,
  shipment: Pick<Shipment, "id" | "route" | "originId" | "destinationId">,
  disruptions: readonly Disruption[],
): Oriented[] {
  const edges = new Map(s.roads.edges.map((e) => [e.id, e]));
  const out: Oriented[] = [];
  let at = shipment.originId;
  for (const edgeId of shipment.route) {
    const edge = edges.get(edgeId);
    if (!edge) {
      throw new RouteError(`${shipment.id}: unknown road ${edgeId}`);
    }
    let forward: boolean;
    if (edge.from === at) forward = true;
    else if (edge.to === at) forward = false;
    else {
      throw new RouteError(
        `${shipment.id}: road ${edgeId} does not start at ${at}`,
      );
    }
    const toNode = forward ? edge.to : edge.from;
    const coordinates = (
      forward ? edge.coordinates : [...edge.coordinates].reverse()
    ) as LngLat[];
    out.push({
      edge,
      fromNode: at,
      toNode,
      coordinates,
      windows: edgeWindows(edge.id, disruptions),
    });
    at = toNode;
  }
  if (at !== shipment.destinationId) {
    throw new RouteError(
      `${shipment.id}: route ends at ${at}, not ${shipment.destinationId}`,
    );
  }
  return out;
}

/**
 * At a permitted node, how long to wait so the truck reaches a known closure
 * ahead just as it reopens, instead of queueing at a road entry where it may
 * not wait. Looks ahead to the next permitted node only, and only at closures
 * already announced at minute t.
 */
function waitAhead(
  s: NetworkSnapshot,
  legs: Oriented[],
  i: number,
  t: number,
): { wait: number; id: string } | null {
  let tt = t;
  let wait = 0;
  let id: string | null = null;
  for (let j = i; j < legs.length; j++) {
    const leg = legs[j]!;
    // Plans with what is known at minute t, not with later announcements.
    const known = leg.windows.filter((w) => w.injectedMinute <= t);
    if (j > i) {
      if (holdingPermitted(s, leg.fromNode)) break;
      const closed = closureAt(known, tt);
      if (closed) {
        wait += closed.endMinute - tt;
        id ??= closed.id;
        tt = closed.endMinute;
        j--; // re-check the same entry: another closure may follow
        continue;
      }
    }
    tt = drive(leg.edge, known, tt).exit;
  }
  return id ? { wait, id } : null;
}

type TimedShipment = Pick<
  Shipment,
  "id" | "route" | "originId" | "destinationId" | "departMinute"
> &
  Partial<
    Pick<
      Shipment,
      "notBefore" | "handoff" | "deliveredMinute" | "vehicleId" | "collect"
    >
  >;

/** A vehicle's breakdown at a node, if it has one there. */
export function breakdownAt(
  disruptions: readonly Disruption[],
  vehicleId: string | undefined,
  nodeId: string,
): Disruption | null {
  if (vehicleId === undefined) return null;
  return (
    disruptions.find(
      (d) =>
        d.kind === "breakdown" &&
        d.vehicleId === vehicleId &&
        d.nodeId === nodeId,
    ) ?? null
  );
}

/**
 * When and how long a breakdown actually holds its truck, read from the
 * truck's own trip: it breaks down once it is at the node at or after the
 * minute it was due to, and the repair takes the same time from then. Null
 * when the truck never stands there (it has gone another way, or left first).
 */
export function breakdownWindow(
  s: NetworkSnapshot,
  d: Disruption,
): { startMinute: number; endMinute: number } | null {
  if (d.kind !== "breakdown") return null;
  for (const y of s.shipments) {
    if (y.vehicleId !== d.vehicleId || y.handoff) continue;
    let t: Timeline;
    try {
      t = routeTimeline(s, y);
    } catch {
      continue;
    }
    const h = t.holds.find((x) => x.disruptionId === d.id);
    if (h) return { startMinute: h.startMinute, endMinute: h.endMinute };
  }
  return null;
}

/** Handovers and carried loads may refer to each other; this bounds the chain. */
const MAX_HANDOVER_DEPTH = 4;

/**
 * Lays a route out in time under the snapshot's disruptions (or the ones
 * given). Throws RouteError if the edges do not form a connected path from
 * origin to destination.
 *
 * A shipment handed over at a hub (`handoff`) rides on its carrier's trip, so
 * its timeline is the carrier's, from the hub to its destination. A
 * `notBefore` handover holds the truck at a node until a set time after both
 * it and the handed-over load have arrived.
 */
export function routeTimeline(
  s: NetworkSnapshot,
  shipment: TimedShipment,
  disruptions: readonly Disruption[] = s.disruptions,
): Timeline {
  return timelineOf(s, shipment, disruptions, 0);
}

function shipmentById(s: NetworkSnapshot, id: string, depth: number) {
  const x = s.shipments.find((sh) => sh.id === id);
  if (!x) throw new RouteError(`unknown shipment ${id}`);
  if (depth > MAX_HANDOVER_DEPTH) {
    throw new RouteError(`${id}: handovers refer to each other in a loop`);
  }
  return x;
}

/** The part of a carrier's trip a handed-over load rides on. */
function carriedTimeline(
  s: NetworkSnapshot,
  shipment: TimedShipment & { handoff: NonNullable<Shipment["handoff"]> },
  disruptions: readonly Disruption[],
  depth: number,
): Timeline {
  const carrier = shipmentById(
    s,
    shipment.handoff.carrierShipmentId,
    depth + 1,
  );
  const trip = timelineOf(s, carrier, disruptions, depth + 1);
  const route = shipment.route.join(",");
  const k = trip.legs.findIndex(
    (l, i) =>
      l.fromNode === shipment.originId &&
      trip.legs
        .slice(i, i + shipment.route.length)
        .map((x) => x.edge.id)
        .join(",") === route,
  );
  const legs = k < 0 ? [] : trip.legs.slice(k, k + shipment.route.length);
  const last = legs[legs.length - 1];
  if (!last || last.toNode !== shipment.destinationId) {
    throw new RouteError(
      `${shipment.id}: its roads are not part of ${carrier.id}'s trip`,
    );
  }
  const reached = k > 0 ? trip.legs[k - 1]!.endMinute : trip.departMinute;
  return {
    legs,
    holds: trip.holds.filter(
      (h) =>
        h.startMinute >= reached - 1e-6 && h.endMinute <= last.endMinute + 1e-6,
    ),
    departMinute: shipment.departMinute,
    arriveExact: last.endMinute,
    arriveMinute: Math.ceil(last.endMinute - 1e-6),
    disruptionIds: trip.disruptionIds,
  };
}

/**
 * When a broken-down vehicle really reached the node: on a trip of its own
 * that drives into it (not a plan's restart there). Null when none does.
 */
function realArrival(
  s: NetworkSnapshot,
  disruptions: readonly Disruption[],
  d: Disruption,
  depth: number,
): number | null {
  if (depth > MAX_HANDOVER_DEPTH) return null;
  for (const y of s.shipments) {
    if (y.vehicleId !== d.vehicleId || y.originId === d.nodeId || y.handoff) {
      continue;
    }
    let t: Timeline;
    try {
      t = timelineOf(s, y, disruptions, depth + 1);
    } catch {
      continue;
    }
    const leg = t.legs.find((l) => l.toNode === d.nodeId);
    if (leg) return leg.endMinute;
  }
  return null;
}

function timelineOf(
  s: NetworkSnapshot,
  shipment: TimedShipment,
  disruptions: readonly Disruption[],
  depth: number,
): Timeline {
  if (shipment.handoff) {
    return carriedTimeline(
      s,
      { ...shipment, handoff: shipment.handoff },
      disruptions,
      depth,
    );
  }
  const oriented = orient(s, shipment, disruptions);
  /** The minute a handed-over load's arrival is recorded, before or after it happens. */
  const loadArrives = (id: string) => {
    const x = shipmentById(s, id, depth + 1);
    return (
      x.deliveredMinute ?? timelineOf(s, x, disruptions, depth + 1).arriveMinute
    );
  };
  // The truck reached the node at t: a handover keeps it there until the
  // load has also arrived and been moved across.
  const collect = shipment.collect;
  const release = (index: number, t: number) =>
    Math.max(
      -Infinity,
      ...(shipment.notBefore ?? [])
        .filter((n) => n.edgeIndex === index)
        .map((n) =>
          n.handover
            ? Math.max(
                n.minute,
                Math.max(t, loadArrives(n.handover.shipmentId)) +
                  n.handover.minutes,
              )
            : n.minute,
        ),
      // A relief trip leaves the site once the load is aboard.
      ...(collect && collect.edgeIndex === index
        ? [Math.max(t, loadArrives(collect.shipmentId)) + collect.minutes]
        : []),
    );
  const legs: Leg[] = [];
  const holds: Hold[] = [];
  const touched = new Set<string>();
  let t = shipment.departMinute;

  const holdAt = (
    nodeId: string,
    lngLat: LngLat,
    until: number,
    id: string | null,
  ) => {
    const last = holds[holds.length - 1];
    if (
      last &&
      last.nodeId === nodeId &&
      last.endMinute === t &&
      last.disruptionId === id
    ) {
      last.endMinute = until; // one continuous wait at the same node
    } else {
      holds.push({
        nodeId,
        lngLat,
        startMinute: t,
        endMinute: until,
        permitted: holdingPermitted(s, nodeId),
        disruptionId: id,
      });
    }
    if (id) touched.add(id);
    t = until;
  };
  const hold = (o: Oriented, until: number, id: string | null) =>
    holdAt(o.fromNode, o.coordinates[0]!, until, id);

  oriented.forEach((o, i) => {
    // A plan's start: the truck leaves this node no earlier than the plan says.
    const reached = t;
    const released = release(i, t);
    if (released > t) hold(o, released, null);
    // A broken-down truck stays where it stopped until it is repaired: it
    // breaks down once it is here at or after the minute it was due to, and
    // the repair takes the same time from then. A plan that restarts the trip
    // here counts from when the truck really got here.
    const broken = breakdownAt(disruptions, shipment.vehicleId, o.fromNode);
    const repair = () => {
      if (!broken || t < broken.startMinute - 1) return;
      const arrived =
        i === 0 && o.fromNode === shipment.originId
          ? (realArrival(s, disruptions, broken, depth) ?? reached)
          : reached;
      const start = Math.max(arrived, broken.startMinute);
      const end = start + (broken.endMinute - broken.startMinute);
      if (end > t) hold(o, end, broken.id);
    };
    const closures = () => {
      for (let c = closureAt(o.windows, t); c; c = closureAt(o.windows, t)) {
        hold(o, c.endMinute, c.id);
      }
    };
    repair();
    if (holdingPermitted(s, o.fromNode)) {
      const ahead = waitAhead(s, oriented, i, t);
      if (ahead && ahead.wait > 0) hold(o, t + ahead.wait, ahead.id);
    }
    closures();
    // Held here for another reason past the minute it breaks down.
    repair();
    closures();
    const driven = drive(o.edge, o.windows, t);
    for (const id of driven.touched) touched.add(id);
    legs.push({
      edge: o.edge,
      fromNode: o.fromNode,
      toNode: o.toNode,
      coordinates: o.coordinates,
      startMinute: t,
      endMinute: driven.exit,
      pieces: driven.pieces,
    });
    t = driven.exit;
  });
  // A plan that ends the trip where the truck already is records the arrival
  // no earlier than the plan's start.
  const end = release(oriented.length, t);
  const lastLeg = oriented[oriented.length - 1];
  if (end > t && lastLeg) {
    holdAt(
      lastLeg.toNode,
      lastLeg.coordinates[lastLeg.coordinates.length - 1]!,
      end,
      null,
    );
  }

  return {
    legs,
    holds,
    departMinute: shipment.departMinute,
    arriveExact: t,
    // Tolerates float noise so an undisrupted 500 stays 500.
    arriveMinute: Math.ceil(t - 1e-6),
    disruptionIds: [...touched].sort(),
  };
}

/**
 * Minutes of holds a plan pays for: waiting for a closure or a handover.
 * A broken-down truck's repair wait happens whatever the plan, so it is left
 * out (and returned separately).
 */
export function holdMinutes(
  s: NetworkSnapshot,
  holds: readonly Hold[],
): { charged: number; repair: number } {
  let charged = 0;
  let repair = 0;
  for (const h of holds) {
    const d = s.disruptions.find((x) => x.id === h.disruptionId);
    if (d?.kind === "breakdown") repair += h.endMinute - h.startMinute;
    else charged += h.endMinute - h.startMinute;
  }
  return { charged, repair };
}

const EARTH_RADIUS_M = 6_371_008.8;

/** Great-circle distance in metres. */
export function haversineMetres(a: LngLat, b: LngLat): number {
  const r = Math.PI / 180;
  const dLat = (b[1] - a[1]) * r;
  const dLng = (b[0] - a[0]) * r;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a[1] * r) * Math.cos(b[1] * r) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(h));
}

export function polylineMetres(points: LngLat[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    total += haversineMetres(points[i - 1]!, points[i]!);
  }
  return total;
}

/** The point a fraction (0..1) of the way along a polyline, by distance. */
export function pointAlong(points: LngLat[], fraction: number): LngLat {
  const first = points[0]!;
  const last = points[points.length - 1]!;
  if (fraction <= 0) return first;
  if (fraction >= 1) return last;
  const target = polylineMetres(points) * fraction;
  let walked = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const step = haversineMetres(a, b);
    if (walked + step >= target && step > 0) {
      const t = (target - walked) / step;
      return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    }
    walked += step;
  }
  return last;
}

export interface Position {
  lngLat: LngLat;
  /** The leg being driven, or null before departure, while holding and after arrival. */
  leg: Leg | null;
  /** 0..1 along the current leg. */
  progress: number;
  /** The wait in progress, if any. */
  hold: Hold | null;
  /** On a closed road, unable to move. */
  stranded: boolean;
}

/** Position on a timeline at a (possibly fractional) simulation minute. */
export function positionAt(timeline: Timeline, minute: number): Position {
  const first = timeline.legs[0]!;
  const last = timeline.legs[timeline.legs.length - 1]!;
  const still = { hold: null, stranded: false };
  if (minute <= timeline.departMinute) {
    return { lngLat: first.coordinates[0]!, leg: null, progress: 0, ...still };
  }
  if (minute >= timeline.arriveExact) {
    return {
      lngLat: last.coordinates[last.coordinates.length - 1]!,
      leg: null,
      progress: 1,
      ...still,
    };
  }
  const hold = timeline.holds.find(
    (h) => h.startMinute <= minute && minute < h.endMinute,
  );
  if (hold) {
    return {
      lngLat: hold.lngLat,
      leg: null,
      progress: 0,
      hold,
      stranded: false,
    };
  }
  const leg =
    timeline.legs.find(
      (l) => l.startMinute <= minute && minute < l.endMinute,
    ) ?? last;
  const piece =
    leg.pieces.find((p) => minute < p.endMinute) ??
    leg.pieces[leg.pieces.length - 1]!;
  const span = piece.endMinute - piece.startMinute;
  const share = span > 0 ? (minute - piece.startMinute) / span : 1;
  const progress =
    piece.fromProgress + (piece.toProgress - piece.fromProgress) * share;
  return {
    lngLat: pointAlong(leg.coordinates, progress),
    leg,
    progress,
    hold: null,
    stranded: piece.fromProgress === piece.toProgress,
  };
}

export interface VehiclePosition {
  lngLat: LngLat;
  /** The shipment it is driving, if moving. */
  shipmentId: string | null;
  /** Road being driven, if moving. */
  edgeId: string | null;
  /** Where it is or was last. */
  atNode: string;
  /** Arrival minute of the current trip, if moving. */
  arriveMinute: number | null;
  /** Waiting at a node for a closure to lift. */
  hold: Hold | null;
  /** Stopped on a road that closed under it. */
  stranded: boolean;
}

/**
 * Where each vehicle is at a minute, from the snapshot as settled. A vehicle
 * follows its earliest undelivered shipment; with none it is parked.
 */
export function vehiclePositions(
  s: NetworkSnapshot,
  minute: number,
): Map<string, VehiclePosition> {
  const nodes = nodePositions(s);
  const out = new Map<string, VehiclePosition>();
  for (const v of s.vehicles) {
    const trip = s.shipments
      .filter((x) => x.vehicleId === v.id && x.status !== "delivered")
      .sort(
        (a, b) => a.departMinute - b.departMinute || a.id.localeCompare(b.id),
      )[0];
    if (!trip) {
      out.set(v.id, {
        lngLat: nodes.get(v.locationId) ?? [0, 0],
        shipmentId: null,
        edgeId: null,
        atNode: v.locationId,
        arriveMinute: null,
        hold: null,
        stranded: false,
      });
      continue;
    }
    const timeline = routeTimeline(s, trip);
    const p = positionAt(timeline, minute);
    const moving =
      minute > timeline.departMinute && minute < timeline.arriveExact;
    out.set(v.id, {
      lngLat: p.lngLat,
      shipmentId: moving ? trip.id : null,
      edgeId: p.leg?.edge.id ?? null,
      atNode:
        minute >= timeline.arriveExact
          ? trip.destinationId
          : (p.hold?.nodeId ?? p.leg?.fromNode ?? trip.originId),
      arriveMinute: moving ? timeline.arriveMinute : null,
      hold: p.hold,
      stranded: p.stranded,
    });
  }
  return out;
}
