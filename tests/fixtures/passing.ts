import {
  WarehouseOpsSchema,
  type NetworkSnapshot,
  type OpsFigure,
  type WarehouseOps,
} from "../../packages/contracts/src/index";
import { advanceTo, validateNetwork } from "../../packages/engine/src/index";
import { synthetic } from "./synthetic";
import { workedExample } from "./workedExample";

/**
 * Hand-checkable fixtures for a passing-truck pickup and a split delivery,
 * on the synthetic network. Test only.
 *
 * Passing truck. Truck 1 carries ORD-1 (100 units, Customer C) on the
 * synthetic route A, RJP, B, KNL, hub H, D, C, arriving at 500 undisrupted. Fog closes the H–D road from minute 200 to 700.
 * Truck 4 left Warehouse B at 200 with its own 50 units for a new Customer F
 * (ORD-3), through KNL and hub H, then a new junction PX:
 *
 *   KNL 311 → H 357 → PX 477 → F 507 (without the plan)
 *
 * Roads near C: H–PX 130 km / 120 min, PX–F 30 km / 30 min, PX–C 15 km /
 * 15 min, C–F 25 km / 25 min. Stopping at C on the way to F adds
 * 15 + 25 − 30 = 10 km and 10 minutes. At 3 seconds a unit, the 100 units
 * take 5 minutes to unload from Truck 1 and 5 to load onto Truck 4, so the
 * stop at H adds 10 minutes: a 20-minute insertion. Truck 1 reaches H at 304,
 * before Truck 4, so Truck 4 does not wait:
 *
 *   H 357, handover 357–367 → PX 487 → C 502 (ORD-1 delivered) → F 527
 *
 * ORD-3's deadline is 507 + slack (with Truck 4 leaving B at 200).
 */

export const PASSING_MINUTE = 210;
export const FOG_ID = "00000000-0000-4000-8000-0000000000f0";

type LatLng = { lat: number; lng: number };

export interface PassingOptions {
  /** Minutes between Truck 4's arrival at F without the plan and ORD-3's deadline. */
  slackMinutes?: number;
  deadlineType?: "hard" | "soft";
  /** Truck 4's own load. */
  ownUnits?: number;
  capacityGrams?: number;
  /** When Truck 4 leaves B; earlier than 153 and it reaches H before Truck 1. */
  carrierDepart?: number;
}

/** The passing-truck fixture, before anything has moved (minute 0). */
export function passingTruck(opts: PassingOptions = {}): NetworkSnapshot {
  const {
    slackMinutes = 30,
    deadlineType = "hard",
    ownUnits = 50,
    capacityGrams = 9_000_000,
    carrierDepart = 200,
  } = opts;
  const s = synthetic();
  s.locations.push({
    id: "CUST-F",
    kind: "customer",
    name: "Customer F",
    lat: 28.56,
    lng: 77.5,
  });
  s.roads.junctions.push({
    id: "J-PX",
    name: "Junction PX",
    lat: 28.64,
    lng: 77.3,
    truckStop: false,
  });
  const node = (id: string): LatLng =>
    s.locations.find((l) => l.id === id) ??
    s.roads.junctions.find((j) => j.id === id)!;
  const road = (
    id: string,
    from: string,
    to: string,
    lengthMetres: number,
    travelMinutes: number,
  ) => {
    const a = node(from);
    const b = node(to);
    s.roads.edges.push({
      id,
      name: `Road ${id.slice(2)}`,
      kind: "highway",
      from,
      to,
      lengthMetres,
      travelMinutes,
      coordinates: [
        [a.lng, a.lat],
        [b.lng, b.lat],
      ],
    });
  };
  road("E-H-PX", "HUB-H", "J-PX", 130_000, 120);
  road("E-PX-F", "J-PX", "CUST-F", 30_000, 30);
  road("E-PX-C", "J-PX", "CUST-C", 15_000, 15);
  road("E-C-F", "CUST-C", "CUST-F", 25_000, 25);

  s.vehicles.push({
    id: "TRK-4",
    name: "Truck 4",
    capacityGrams,
    capacityLitres: 30_000,
    storageClasses: ["ambient"],
    locationId: "WH-B",
    status: "idle",
  });
  const b = s.stock.find((r) => r.warehouseId === "WH-B")!;
  b.available -= ownUnits;
  b.reserved += ownUnits;
  s.orders.push({
    id: "ORD-3",
    customerId: "CUST-F",
    skuId: "SKU-BLANKET",
    quantity: ownUnits,
    earliestMinute: 0,
    // B to F without the plan: 111 + 46 + 120 + 30 minutes.
    deadlineMinute: carrierDepart + 307 + slackMinutes,
    deadlineType,
    priority: "standard",
    divisible: false,
    latePenaltyPaisePerHour: 30_000,
  });
  s.shipments.push({
    id: "SHP-3",
    orderId: "ORD-3",
    skuId: "SKU-BLANKET",
    quantity: ownUnits,
    originId: "WH-B",
    destinationId: "CUST-F",
    vehicleId: "TRK-4",
    status: "planned",
    route: ["E-B-KNL", "E-KNL-H", "E-H-PX", "E-PX-F"],
    departMinute: carrierDepart,
  });
  s.disruptions = [
    {
      id: FOG_ID,
      kind: "fog",
      zoneId: "FOG-KNL",
      edgeIds: ["E-H-D"],
      injectedMinute: 200,
      startMinute: 200,
      endMinute: 700,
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

/** The fixture as the simulation has it at a minute. */
export const passingAt = (minute = PASSING_MINUTE, opts: PassingOptions = {}) =>
  advanceTo(passingTruck(opts), minute).snapshot;

const figure = (value: number, note: string): OpsFigure => ({
  value,
  basis: "test",
  sources: [],
  note,
});

/** Test-only handling: 100 units unload in 5 minutes and load in 5. */
export function passingOps(): WarehouseOps {
  return WarehouseOpsSchema.parse({
    id: "passing-truck-ops",
    title: "Passing-truck test operations (test only)",
    note: "Round figures for hand-checkable tests.",
    unloadSecondsPerUnit: figure(3, "100 units in 5 minutes; test only."),
    loadSecondsPerUnit: figure(3, "100 units in 5 minutes; test only."),
    storageDays: figure(1, "One day; test only."),
    disposition: {
      kind: "use-locally",
      text: "The warehouse keeps the units for its own orders.",
    },
  });
}

/**
 * The worked example with too little free stock anywhere for one warehouse
 * to replace Truck 1's 100 units: D has `atD` units free, A has `atA` and a
 * free Truck 5 parked there, and B's free stock has no free truck (Truck 3
 * is booked for Jaipur). The load is stored at B, as in the worked example.
 */
export function splitExample(atD = 60, atA = 40): NetworkSnapshot {
  const s = workedExample();
  s.stock.find((r) => r.warehouseId === "WH-D")!.available = atD;
  s.stock.find((r) => r.warehouseId === "WH-A")!.available = atA;
  s.vehicles.push({
    id: "TRK-5",
    name: "Truck 5",
    capacityGrams: 9_000_000,
    capacityLitres: 30_000,
    storageClasses: ["ambient"],
    locationId: "WH-A",
    status: "idle",
  });
  const violations = validateNetwork(s);
  if (violations.length) {
    throw new Error(violations.map((v) => v.message).join("; "));
  }
  return s;
}
