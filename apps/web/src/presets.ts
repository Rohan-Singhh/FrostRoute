import {
  HORIZON_MINUTE,
  type BreakdownCause,
  type NetworkSnapshot,
} from "../../../packages/contracts/src/index";
import { duration } from "./costs";
import { BREAKDOWNS, breakdownPlaces } from "./events";

/**
 * The three ready-made days on the weather step, and the choices each one
 * sets. Everything a preset sets can also be picked by hand under
 * "Customise the day"; a day that matches no preset is a custom day.
 */

export type DayHow = "closed" | "thick" | "light" | "pileup";
export interface FogPick {
  how: DayHow;
  hours: number;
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
}

export type PresetId = "fog" | "breakdown" | "clear";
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

/** The first minute new events can start at. */
export function eventStart(minute: number): number {
  return Math.min(HORIZON_MINUTE - 1, Math.ceil(minute));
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
 */
export function dayPresets(
  s: NetworkSnapshot,
  minute: number,
  hhmm: (minute: number) => string,
): Preset[] {
  const order =
    s.orders.find((o) => o.deadlineType === "hard") ?? s.orders[0] ?? null;
  const sku = s.skus.find((k) => k.id === order?.skuId);
  const cargo = order
    ? `${order.quantity} cartons of ${(sku?.name ?? "goods").split(",")[0]!.toLowerCase()}`
    : "the goods";
  const to =
    s.locations.find((l) => l.id === order?.customerId)?.name ?? "the customer";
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

  const trip = order
    ? s.shipments.find(
        (x) =>
          x.orderId === order.id &&
          x.vehicleId !== undefined &&
          x.status !== "delivered",
      )
    : undefined;
  const places = trip?.vehicleId
    ? breakdownPlaces(s, trip.vehicleId, minute)
    : [];
  const place = places.find((p) => /jewar/i.test(p.name)) ?? places[0];
  if (trip?.vehicleId && place) {
    const truck =
      s.vehicles.find((v) => v.id === trip.vehicleId)?.name ?? trip.vehicleId;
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
      .map((k) => `${k}:${p[k]!.how}:${p[k]!.hours}`)
      .join("|");
  const truck = (d: DayBreakdown | null) =>
    d ? `${d.vehicleId}:${d.cause}:${d.nodeId}` : "";
  return (
    belts(a.picked) === belts(b.picked) &&
    a.rule === b.rule &&
    truck(a.breakdown) === truck(b.breakdown)
  );
}

/** The preset a setup matches, or null for a custom day. */
export function matchPreset(
  presets: readonly Preset[],
  setup: DaySetup,
): PresetId | null {
  return presets.find((p) => sameSetup(p.setup, setup))?.id ?? null;
}
