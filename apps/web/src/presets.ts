import {
  HORIZON_MINUTE,
  NetworkSnapshotSchema,
  type BreakdownCause,
  type NetworkSnapshot,
} from "../../../packages/contracts/src/index";
import { edgesInZone, routeTimeline } from "../../../packages/engine/src/index";
import {
  DEFAULT_FIXTURE,
  FIXTURE_DATA,
  HANDOVER_FIXTURE,
} from "../../api/src/fixtureData";
import { duration } from "./costs";
import { BREAKDOWNS, breakdownPlaces } from "./events";

/**
 * The ready-made days on the weather step, and the choices each one sets.
 * Everything a preset sets can also be picked by hand under "Customise the
 * day"; a day that matches no preset is a custom day. One day runs on its
 * own variant of the network (see `fixture`): choosing it starts a new run.
 */

export { DEFAULT_FIXTURE, HANDOVER_FIXTURE };

const snapshots = new Map<string, NetworkSnapshot | null>();
/** A fixture as a run starts from it, at 05:00. Shared: do not change it. */
export function fixtureSnapshot(id: string): NetworkSnapshot | null {
  if (!snapshots.has(id)) {
    const raw = Object.hasOwn(FIXTURE_DATA, id)
      ? (FIXTURE_DATA[id] as { snapshot?: unknown }).snapshot
      : undefined;
    const parsed = NetworkSnapshotSchema.safeParse(raw);
    snapshots.set(id, parsed.success ? parsed.data : null);
  }
  return snapshots.get(id)!;
}

export type DayHow = "closed" | "thick" | "light" | "pileup";
export interface FogPick {
  how: DayHow;
  hours: number;
  /** When it starts, if later than now: a closure ahead of a moving truck. */
  from?: number;
}
export interface DayBreakdown {
  vehicleId: string;
  cause: BreakdownCause;
  nodeId: string;
}
/** Everything the weather step can choose. */
export interface DaySetup {
  picked: Record<string, FogPick>;
  rule: boolean;
  breakdown: DayBreakdown | null;
  /** The network the day runs on, when not the default one. */
  fixture?: string;
}

export type PresetId = "fog" | "moving" | "breakdown" | "handover" | "clear";
export interface Preset {
  id: PresetId;
  title: string;
  /** One sentence: the cargo, where it goes, its deadline and what goes wrong. */
  text: string;
  setup: DaySetup;
}

/** The fog belt the default day closes: right after Agra, on the main route. */
export const PRESET_BELT = "FOG-AGE";
const PRESET_FOG: FogPick = { how: "closed", hours: 6 };
const PRESET_CAUSE: BreakdownCause = "tyre-burst";

/**
 * Fog ahead of a moving truck: Etawah to Kannauj closes from 11:00 to 15:00,
 * after the hospital's truck has set off but before it gets there.
 */
export const MOVING_BELT = "FOG-ELK";
const MOVING_FOG: FogPick = { how: "closed", hours: 4, from: 360 };

/**
 * A passing truck can help: on the variant network, the hospital's truck
 * stops with an engine failure at the transfer hub just before another
 * truck passes it.
 */
const HANDOVER_CAUSE: BreakdownCause = "engine";

/** The first minute new events can start at. */
export function eventStart(minute: number): number {
  return Math.min(HORIZON_MINUTE - 1, Math.ceil(minute));
}

/** When a fog pick starts and ends, if the day is set at `minute`. */
export function fogWindow(
  pick: FogPick,
  minute: number,
): { startMinute: number; endMinute: number } {
  const startMinute = Math.max(eventStart(minute), pick.from ?? 0);
  return {
    startMinute,
    endMinute: Math.min(HORIZON_MINUTE, startMinute + pick.hours * 60),
  };
}

/** "Agra–Lucknow Expressway belt, Etawah to Kannauj" → "the Agra–Lucknow Expressway between Etawah and Kannauj". */
function beltWords(name: string): string {
  const m = /^(.+?)(?: belt)?, (.+) to (.+)$/.exec(name);
  return m ? `the ${m[1]} between ${m[2]} and ${m[3]}` : name;
}

/** The delivery with a hard deadline (the hospital's): the one at stake. */
function orderAtStake(s: NetworkSnapshot) {
  const order =
    s.orders.find((o) => o.deadlineType === "hard") ?? s.orders[0] ?? null;
  const sku = s.skus.find((k) => k.id === order?.skuId);
  const trip = order
    ? s.shipments.find(
        (x) =>
          x.orderId === order.id &&
          x.vehicleId !== undefined &&
          x.status !== "delivered",
      )
    : undefined;
  return {
    order,
    cargo: order
      ? `${order.quantity} cartons of ${(sku?.name ?? "goods").split(",")[0]!.toLowerCase()}`
      : "the goods",
    to:
      s.locations.find((l) => l.id === order?.customerId)?.name ??
      "the customer",
    trip,
    truck: trip?.vehicleId
      ? (s.vehicles.find((v) => v.id === trip.vehicleId)?.name ??
        trip.vehicleId)
      : "",
  };
}

/**
 * The handover day, built from the variant network at 05:00: where the
 * hospital's truck breaks down (the transfer hub) and the truck that passes
 * there after it. Null when the variant has no such pair.
 */
export function handoverPreset(
  v: NetworkSnapshot,
  hhmm: (minute: number) => string,
): Preset | null {
  const { order, cargo, to, trip, truck } = orderAtStake(v);
  if (!order || !trip?.vehicleId) return null;
  const hub = breakdownPlaces(v, trip.vehicleId, 0).find((p) =>
    v.locations.some((l) => l.id === p.nodeId && l.kind === "hub"),
  );
  if (!hub) return null;
  const passing = v.shipments
    .filter((x) => x.vehicleId !== trip.vehicleId && x.status !== "delivered")
    .map((x) => {
      const t = routeTimeline(v, x);
      const leg = t.legs.find(
        (l) => l.toNode === hub.nodeId && l.endMinute > hub.minute,
      );
      return leg
        ? {
            x,
            departs: t.departMinute,
            minute: Math.ceil(leg.endMinute - 1e-6),
          }
        : null;
    })
    .filter((p) => p !== null)
    .sort((a, b) => a.minute - b.minute)[0];
  if (!passing) return null;
  const name = (id: string) => v.locations.find((l) => l.id === id)?.name ?? id;
  const carrier =
    v.vehicles.find((t) => t.id === passing.x.vehicleId)?.name ??
    passing.x.vehicleId;
  const repair = BREAKDOWNS.causes[HANDOVER_CAUSE].repairMinutes;
  return {
    id: "handover",
    title: "A passing truck can help",
    // The trucks' plan differs from the other days: say so.
    text: `On another plan for the day, ${truck} takes ${cargo} from ${name(trip.originId)} to ${to} by ${hhmm(order.deadlineMinute)}, and ${carrier} leaves ${name(passing.x.originId)} at ${hhmm(passing.departs)} for ${name(passing.x.destinationId)}. ${truck} has an engine failure at ${hub.name} at ${hhmm(hub.minute)} and stands for about ${duration(repair)}; ${carrier} passes there at ${hhmm(passing.minute)}.`,
    setup: {
      picked: {},
      rule: false,
      breakdown: {
        vehicleId: trip.vehicleId,
        cause: HANDOVER_CAUSE,
        nodeId: hub.nodeId,
      },
      fixture: HANDOVER_FIXTURE,
    },
  };
}

/** The day the step opens on: fog closes the expressway after Agra. */
export function defaultSetup(s: NetworkSnapshot): DaySetup {
  return {
    picked: s.fogZones.some((z) => z.id === PRESET_BELT)
      ? { [PRESET_BELT]: { ...PRESET_FOG } }
      : {},
    rule: false,
    breakdown: null,
  };
}

/**
 * The presets that make sense at this minute, built from the run itself:
 * the delivery with a hard deadline (the hospital's) is the one at stake.
 * With `variant` (the handover network at 05:00), the handover day too.
 */
export function dayPresets(
  s: NetworkSnapshot,
  minute: number,
  hhmm: (minute: number) => string,
  variant?: NetworkSnapshot | null,
): Preset[] {
  const { order, cargo, to, trip, truck } = orderAtStake(s);
  const due = order ? hhmm(order.deadlineMinute) : "";
  const start = eventStart(minute);
  const delivered =
    order !== null &&
    s.shipments.some((x) => x.orderId === order.id) &&
    s.shipments
      .filter((x) => x.orderId === order.id)
      .every((x) => x.status === "delivered");
  const out: Preset[] = [];

  if (s.fogZones.some((z) => z.id === PRESET_BELT)) {
    const end = Math.min(HORIZON_MINUTE, start + PRESET_FOG.hours * 60);
    out.push({
      id: "fog",
      title: "Fog closes the expressway",
      text: delivered
        ? `Fog closes the Agra–Lucknow Expressway after Agra from ${hhmm(start)} to ${hhmm(end)}.`
        : `Fog closes the Agra–Lucknow Expressway after Agra from ${hhmm(start)} to ${hhmm(end)}, in the way of ${cargo} for ${to}, due by ${due}.`,
      setup: defaultSetup(s),
    });
  }

  // The truck has set off by the time the belt closes and has not passed it.
  const belt = s.fogZones.find((z) => z.id === MOVING_BELT);
  if (belt && trip && start <= MOVING_FOG.from!) {
    const roads = new Set(edgesInZone(s, belt));
    let ahead = false;
    try {
      const t = routeTimeline(s, trip);
      ahead =
        t.departMinute < MOVING_FOG.from! &&
        t.legs.some(
          (l) => roads.has(l.edge.id) && l.endMinute > MOVING_FOG.from!,
        );
    } catch {
      // A trip the engine cannot follow gets no moving-truck day.
    }
    if (ahead) {
      const w = fogWindow(MOVING_FOG, minute);
      out.push({
        id: "moving",
        title: "Fog ahead of a moving truck",
        text: `${truck} is already on the road with ${cargo} for ${to}, due by ${due}, when fog closes ${beltWords(belt.name)} from ${hhmm(w.startMinute)} to ${hhmm(w.endMinute)}.`,
        setup: {
          picked: { [MOVING_BELT]: { ...MOVING_FOG } },
          rule: false,
          breakdown: null,
        },
      });
    }
  }

  const places = trip?.vehicleId
    ? breakdownPlaces(s, trip.vehicleId, minute)
    : [];
  const place = places.find((p) => /jewar/i.test(p.name)) ?? places[0];
  if (trip?.vehicleId && place) {
    const repair = BREAKDOWNS.causes[PRESET_CAUSE].repairMinutes;
    out.push({
      id: "breakdown",
      title: "A truck breaks down",
      text: `${truck}, taking ${cargo} to ${to} by ${due}, bursts a tyre at ${place.name} at ${hhmm(place.minute)} and stands for about ${duration(repair)} until a mechanic fixes it.`,
      setup: {
        picked: {},
        rule: false,
        breakdown: {
          vehicleId: trip.vehicleId,
          cause: PRESET_CAUSE,
          nodeId: place.nodeId,
        },
      },
    });
  }

  const handover = variant ? handoverPreset(variant, hhmm) : null;
  if (handover) out.push(handover);

  out.push({
    id: "clear",
    title: "A clear day",
    // Only promise an on-time arrival on an untouched day: later in the day,
    // what has already gone wrong stays.
    text:
      s.disruptions.length > 0 || delivered
        ? "Nothing more goes wrong: the day plays on as it is."
        : `No fog and no breakdowns: ${cargo} reach ${to} before the ${due} deadline.`,
    setup: { picked: {}, rule: false, breakdown: null },
  });
  return out;
}

/** True when two setups add exactly the same events. */
export function sameSetup(a: DaySetup, b: DaySetup): boolean {
  const belts = (p: DaySetup["picked"]) =>
    Object.keys(p)
      .sort()
      .map((k) => `${k}:${p[k]!.how}:${p[k]!.hours}:${p[k]!.from ?? ""}`)
      .join("|");
  const truck = (d: DayBreakdown | null) =>
    d ? `${d.vehicleId}:${d.cause}:${d.nodeId}` : "";
  return (
    belts(a.picked) === belts(b.picked) &&
    a.rule === b.rule &&
    truck(a.breakdown) === truck(b.breakdown) &&
    (a.fixture ?? DEFAULT_FIXTURE) === (b.fixture ?? DEFAULT_FIXTURE)
  );
}

/** The preset a setup matches, or null for a custom day. */
export function matchPreset(
  presets: readonly Preset[],
  setup: DaySetup,
): PresetId | null {
  return presets.find((p) => sameSetup(p.setup, setup))?.id ?? null;
}
