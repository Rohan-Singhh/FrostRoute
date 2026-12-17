import {
  RateCardSchema,
  type NetworkSnapshot,
  type Rate,
  type RateCard,
} from "../../packages/contracts/src/index";
import { validateNetwork } from "../../packages/engine/src/index";
import { synthetic } from "./synthetic";

/**
 * The owner's worked acceptance example, on the synthetic network, with
 * test-only rates. Kept apart from the corridor's sourced rates.
 *
 * Truck 1 carries ORD-1 (100 units, Rs 500 an hour late) from A to C through
 * B, KNL, hub H and D; undisrupted it arrives at minute 500. Fog closes the
 * H–D road from minute 130 to 664. At minute 130 the truck is on the RJP–B
 * road, short of the closure, so every plan starts at B at minute 147.
 *
 * - Wait: it holds at hub H from 304 to 664, 6 hours, and arrives at 860.
 * - Detour: B–YNR–SML–C, 120 km and 180 minutes longer than B to C as planned.
 *
 * To make those round numbers the example lengthens the three detour roads
 * (still within validateNetwork's 0.95–1.6 times their drawn line) and drops
 * the H–SML road, so B–YNR–SML–C is the only detour.
 */

export const WORKED_MINUTE = 130;
export const CLOSURE_ID = "00000000-0000-4000-8000-00000000c10d";

export function workedExample(slackMinutes = 60): NetworkSnapshot {
  const s = synthetic();
  s.roads.edges = s.roads.edges.filter((e) => e.id !== "E-H-SML");
  const set = (id: string, lengthMetres: number, travelMinutes: number) => {
    const e = s.roads.edges.find((r) => r.id === id)!;
    e.lengthMetres = lengthMetres;
    e.travelMinutes = travelMinutes;
  };
  set("E-B-YNR", 85_000, 120);
  set("E-YNR-SML", 140_000, 200);
  set("E-SML-C", 140_900, 213);
  s.orders.find((o) => o.id === "ORD-1")!.deadlineMinute = 500 + slackMinutes;
  s.disruptions = [
    {
      id: CLOSURE_ID,
      kind: "fog",
      zoneId: "FOG-KNL",
      edgeIds: ["E-H-D"],
      injectedMinute: WORKED_MINUTE,
      startMinute: WORKED_MINUTE,
      endMinute: 664,
      effect: { type: "closure" },
      requestDigest: "0".repeat(64),
    },
  ];
  const violations = validateNetwork(s);
  if (violations.length) {
    throw new Error(violations.map((v) => v.message).join("; "));
  }
  return s;
}

const rate = (
  label: string,
  unit: Rate["unit"],
  paise: number,
  per = 1,
): Rate => ({
  label,
  unit,
  paise,
  per,
  basis: "test",
  sources: [],
  note: "Round number from the worked example; test only.",
  rounding: "Pro rata, rounded to the nearest paisa.",
  free: 0,
  capPaise: null,
});

/**
 * Rs 12 a km covers driving (fuel and driver), Rs 100 an idle hour, and the
 * substitution's handling, storage, dispatch and vehicle charges. No tolls or
 * other incremental expenses. Replenishment is explicitly zero: B can use the
 * incoming stock locally and D has surplus.
 */
export function workedRates(replenishmentPaisePerUnit = 0): RateCard {
  return RateCardSchema.parse({
    id: "worked-example",
    title: "Worked example rates (test only)",
    note: "Hand-checkable rates from the owner's worked example.",
    distance: { ...rate("Driving", "km", 1200), includes: ["fuel", "driver"] },
    driving: null,
    waiting: rate("Idle time", "hour", 10_000),
    handling: rate("Handling at B", "unit", 250),
    storage: rate("Storage at B", "unit-day", 22),
    dispatch: rate("Dispatch handling at D", "unit", 375),
    vehicle: rate("Vehicle base charge", "trip", 80_000),
    replenishment: rate("Replenishment", "unit", replenishmentPaisePerUnit),
    tolls: null,
    latePenalty: {
      graceMinutes: 0,
      capPaise: null,
      rounding: "Pro rata per minute.",
      note: "The order's own rate, no grace or cap.",
    },
  });
}
