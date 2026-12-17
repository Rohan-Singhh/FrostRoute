import {
  RateCardSchema,
  WarehouseOpsSchema,
  type NetworkSnapshot,
  type OpsFigure,
  type Rate,
  type RateCard,
  type WarehouseOps,
} from "../../packages/contracts/src/index";
import { validateNetwork } from "../../packages/engine/src/index";
import { synthetic } from "./synthetic";

/**
 * The owner's worked acceptance example, on the synthetic network, with
 * test-only rates. Kept apart from the corridor's sourced rates.
 *
 * Truck 1 carries ORD-1 (100 units, Rs 500 an hour late) from A to C through
 * junction BX, KNL, hub H and D; undisrupted it arrives at minute 500. Fog
 * closes the H–D road from minute 130 to 664. At minute 130 the truck is on
 * the RJP–BX road, short of the closure, so every plan starts at BX at 147.
 *
 * - Wait: it holds at hub H from 304 to 664, 6 hours, and arrives at 860.
 * - Detour: BX–B–YNR–SML–C, 120 km and 180 minutes longer than BX to C as
 *   planned.
 * - Substitute: Truck 1 turns off at BX for Warehouse B, 10 km off its route,
 *   where the load is stored; Truck 2, parked at Warehouse D, carries 100
 *   units of D's free stock 20 km to C.
 *
 * To make those round numbers the example reshapes the synthetic network
 * (every road stays within validateNetwork's 0.95–1.6 times its drawn line):
 * Warehouse B sits on a 10 km spur from a new junction BX on the A–KNL road,
 * Warehouse D moves 20 km from C, the detour roads are lengthened, and the
 * H–SML and RJP–ZRK roads are dropped so BX–B–YNR–SML–C is the only detour.
 */

export const WORKED_MINUTE = 130;
export const CLOSURE_ID = "00000000-0000-4000-8000-00000000c10d";

type LatLng = { lat: number; lng: number };

export function workedExample(slackMinutes = 60): NetworkSnapshot {
  const s = synthetic();
  const node = (id: string): LatLng =>
    s.locations.find((l) => l.id === id) ??
    s.roads.junctions.find((j) => j.id === id)!;
  // Warehouse D, 20 km from C.
  Object.assign(
    s.locations.find((l) => l.id === "WH-D")!,
    { lat: 28.7, lng: 77.215 },
  );
  s.roads.junctions.push({
    id: "J-BX",
    name: "Junction BX",
    lat: 30.3,
    lng: 76.74,
    truckStop: false,
  });
  s.roads.edges = s.roads.edges.filter(
    (e) => !["E-H-SML", "E-RJP-ZRK", "E-RJP-B", "E-B-KNL"].includes(e.id),
  );
  /** A straight road between two nodes. */
  const road = (
    id: string,
    from: string,
    to: string,
    lengthMetres: number,
    travelMinutes: number,
  ) => {
    const a = node(from);
    const b = node(to);
    const e = {
      id,
      name: `Road ${id.slice(2)}`,
      kind: "highway" as const,
      from,
      to,
      lengthMetres,
      travelMinutes,
      coordinates: [
        [a.lng, a.lat],
        [b.lng, b.lat],
      ] as [number, number][],
    };
    const i = s.roads.edges.findIndex((r) => r.id === id);
    if (i >= 0)
      s.roads.edges[i] = {
        ...s.roads.edges[i]!,
        ...e,
        name: s.roads.edges[i]!.name,
      };
    else s.roads.edges.push(e);
  };
  road("E-RJP-BX", "J-RJP", "J-BX", 26_000, 30);
  road("E-BX-KNL", "J-BX", "J-KNL", 80_000, 111);
  road("E-BX-B", "J-BX", "WH-B", 10_000, 13);
  road("E-H-D", "HUB-H", "WH-D", 85_000, 82);
  road("E-D-C", "WH-D", "CUST-C", 20_000, 114);
  const set = (id: string, lengthMetres: number, travelMinutes: number) => {
    const e = s.roads.edges.find((r) => r.id === id)!;
    e.lengthMetres = lengthMetres;
    e.travelMinutes = travelMinutes;
  };
  set("E-B-YNR", 85_000, 120);
  set("E-YNR-SML", 140_000, 200);
  set("E-SML-C", 108_000, 200);
  s.shipments.find((x) => x.id === "SHP-1")!.route = [
    "E-A-RJP",
    "E-RJP-BX",
    "E-BX-KNL",
    "E-KNL-H",
    "E-H-D",
    "E-D-C",
  ];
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

const figure = (value: number, note: string): OpsFigure => ({
  value,
  basis: "test",
  sources: [],
  note,
});

/**
 * Test-only warehouse operations: 100 units unload in an hour and load in an
 * hour, and a diverted load is stored for one day, then used where it is.
 */
export function workedOps(): WarehouseOps {
  return WarehouseOpsSchema.parse({
    id: "worked-example-ops",
    title: "Worked example warehouse operations (test only)",
    note: "Round figures for hand-checkable tests.",
    unloadSecondsPerUnit: figure(36, "100 units an hour; test only."),
    loadSecondsPerUnit: figure(36, "100 units an hour; test only."),
    storageDays: figure(1, "One day; test only."),
    disposition: {
      kind: "use-locally",
      text: "The warehouse keeps the units for its own orders.",
    },
  });
}
