import { z } from "zod";
import { ApprovalReceiptSchema } from "./recovery.ts";

/**
 * The logistics network as one snapshot. Units are integers throughout:
 * money in paise, time in simulation minutes from the run's start,
 * weight in grams, volume in litres. Cross-record rules (references,
 * capacity, conservation) live in packages/engine/src/state.ts.
 */

const id = z
  .string()
  .regex(/^[A-Z][A-Z0-9-]{0,31}$/, "IDs are uppercase letters, digits and -");
const count = z.number().int().nonnegative();
/** A data file's own ID: lowercase words joined by -. */
const slug = z.string().regex(/^[a-z][a-z0-9-]{0,40}$/);
const positive = z.number().int().positive();
const minute = z.number().int().nonnegative();
const paise = z.number().int().nonnegative();

export const StorageClassSchema = z.enum(["ambient", "chilled"]);

export const LocationSchema = z
  .object({
    id,
    kind: z.enum(["warehouse", "customer", "hub"]),
    name: z.string().min(1),
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
  })
  .strict();

export const WarehouseSchema = z
  .object({
    locationId: id,
    storageClasses: z.array(StorageClassSchema).min(1),
    /** Total units the site can hold across available, reserved and stored. */
    capacityUnits: positive,
    receivingOpenMinute: minute,
    receivingCloseMinute: minute,
    /** May its stock fulfil another site's order? */
    allowsSubstitution: z.boolean(),
  })
  .strict()
  .refine((w) => w.receivingCloseMinute > w.receivingOpenMinute, {
    message: "receiving must close after it opens",
  });

export const SkuSchema = z
  .object({
    id,
    name: z.string().min(1),
    unitWeightGrams: positive,
    unitVolumeLitres: positive,
    storageClass: StorageClassSchema,
    /** Interchangeable units may be fulfilled from another warehouse. */
    interchangeable: z.boolean(),
  })
  .strict();

export const VehicleSchema = z
  .object({
    id,
    name: z.string().min(1),
    capacityGrams: positive,
    capacityLitres: positive,
    storageClasses: z.array(StorageClassSchema).min(1),
    /** Last location the vehicle left or is parked at. Movement arrives in CP04. */
    locationId: id,
    status: z.enum(["idle", "en-route"]),
  })
  .strict();

/** Units of one SKU held at one warehouse. In-transit and delivered units are derived from shipments. */
export const StockSchema = z
  .object({
    warehouseId: id,
    skuId: id,
    available: count,
    reserved: count,
    /** Received from a diverted shipment and held for later disposition. */
    stored: count,
  })
  .strict();

export const OrderSchema = z
  .object({
    id,
    customerId: id,
    skuId: id,
    quantity: positive,
    earliestMinute: minute,
    deadlineMinute: minute,
    deadlineType: z.enum(["hard", "soft"]),
    priority: z.enum(["priority", "standard"]),
    /** May the quantity be split across sources (CP08)? */
    divisible: z.boolean(),
    latePenaltyPaisePerHour: paise,
    /**
     * Why the deadline matters to the customer, in one plain sentence, shown
     * beside the delivery rule. Optional: runs saved without it still load.
     */
    deadlineReason: z.string().trim().min(1).max(200).optional(),
  })
  .strict()
  .refine((o) => o.deadlineMinute > o.earliestMinute, {
    message: "deadline must be after the earliest delivery minute",
  });

/**
 * A physical movement of units for an order, or a transfer between
 * warehouses when it has no order (a diverted load). planned = reserved at
 * the origin, in-transit = on the vehicle, delivered = at the destination.
 */
export const ShipmentSchema = z
  .object({
    id,
    /** The order it delivers; absent for a transfer to a warehouse (or to a hub, for a handover). */
    orderId: id.optional(),
    /** The order a diverted load was meant for, kept for the record. */
    divertedFromOrderId: id.optional(),
    /**
     * At a warehouse destination, the stock state the units land in:
     * available (the default) or stored, held for later disposition.
     */
    receiveAs: z.enum(["available", "stored"]).optional(),
    /**
     * The vehicle enters route[edgeIndex] no earlier than minute (an index
     * equal to the route's length holds the arrival). Set when a plan changes
     * a shipment's route from a node, so travel already done stays as it was.
     */
    notBefore: z
      .array(
        z
          .object({
            edgeIndex: z.number().int().nonnegative(),
            minute: z.number().nonnegative(),
            /**
             * A handover at the node: the vehicle also stays until `minutes`
             * after both it and shipment `shipmentId` have arrived there.
             */
            handover: z
              .object({
                shipmentId: id,
                minutes: z.number().int().nonnegative(),
              })
              .strict()
              .optional(),
          })
          .strict(),
      )
      .max(8)
      .optional(),
    /**
     * Units handed over at the origin hub: they came off shipment
     * fromShipmentId there and ride on carrierShipmentId's trip (the same
     * vehicle), so this shipment's timing is that trip's, from the hub to
     * the destination.
     */
    handoff: z
      .object({ fromShipmentId: id, carrierShipmentId: id })
      .strict()
      .optional(),
    /**
     * A relief trip: the vehicle sets off empty, and at the node where
     * route[edgeIndex] starts collects the whole load of shipment shipmentId
     * (a truck broken down there). It leaves that node `minutes` after both
     * have arrived. Its units are that shipment's, never the origin's stock.
     */
    collect: z
      .object({
        shipmentId: id,
        edgeIndex: z.number().int().nonnegative(),
        minutes: z.number().int().nonnegative(),
      })
      .strict()
      .optional(),
    skuId: id,
    quantity: positive,
    originId: id,
    destinationId: id,
    vehicleId: id,
    status: z.enum(["planned", "in-transit", "delivered"]),
    /** Road edges driven in order, from origin to destination. */
    route: z.array(id).min(1).max(32),
    /** Simulation minute the vehicle leaves the origin. */
    departMinute: minute,
    /** Set when the shipment arrives. */
    deliveredMinute: minute.optional(),
  })
  .strict();

const lngLat = z.tuple([
  z.number().min(-180).max(180),
  z.number().min(-90).max(90),
]);

/** A road node that is not a business location. */
export const JunctionSchema = z
  .object({
    id,
    name: z.string().min(1),
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
    /** A truck stop where a loaded truck may wait out a closure. */
    truckStop: z.boolean(),
  })
  .strict();

/** A two-way road between two nodes (locations or junctions). */
export const RoadEdgeSchema = z
  .object({
    id,
    name: z.string().min(1),
    kind: z.enum(["expressway", "highway", "state", "city"]),
    from: id,
    to: id,
    lengthMetres: positive,
    travelMinutes: positive,
    /** [lng, lat] points from `from` to `to`. */
    coordinates: z.array(lngLat).min(2).max(200),
  })
  .strict();

export const RoadNetworkSchema = z
  .object({
    /** Where the geometry came from. Shown to users. */
    source: z.string().min(1),
    /** Day the road data was captured (YYYY-MM-DD), when it was captured. */
    capturedOn: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
    /** Assumed truck speeds behind `travelMinutes`, by road class. */
    speedsKmh: z
      .object({
        expressway: positive,
        highway: positive,
        state: positive,
        city: positive,
      })
      .strict()
      .optional(),
    junctions: z.array(JunctionSchema),
    edges: z.array(RoadEdgeSchema).min(1),
  })
  .strict();

/** An area where fog can form. Roads mostly inside it are affected together. */
export const FogZoneSchema = z
  .object({
    id,
    name: z.string().min(1),
    /** Closed ring of [lng, lat] points: the first point repeats at the end. */
    polygon: z.array(lngLat).min(4).max(64),
  })
  .strict()
  .refine(
    (zone) => {
      const a = zone.polygon[0]!;
      const b = zone.polygon[zone.polygon.length - 1]!;
      return a[0] === b[0] && a[1] === b[1];
    },
    { message: "a fog zone polygon must be closed" },
  );

/** Most disruptions one run may hold. */
export const MAX_DISRUPTIONS = 20;

const FogEffectSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("slowdown"),
      /** Trucks drive at this share of their normal speed. */
      speedPercent: z.number().int().min(10).max(90),
    })
    .strict(),
  z.object({ type: z.literal("closure") }).strict(),
]);
export type FogEffect = z.infer<typeof FogEffectSchema>;

/** What can go wrong in a winter day on the corridor. */
export const DisruptionKindSchema = z.enum([
  /** Fog over a belt of road: a closure or a slowdown. */
  "fog",
  /** A fog pile-up: a belt of road closed while it is cleared. */
  "accident",
  /** A seasonal speed limit for trucks on some roads. */
  "speed-limit",
  /** One truck stops at a road node until it is repaired. */
  "breakdown",
]);
export type DisruptionKind = z.infer<typeof DisruptionKindSchema>;

export const BreakdownCauseSchema = z.enum(["tyre-burst", "battery", "engine"]);
export type BreakdownCause = z.infer<typeof BreakdownCauseSchema>;

/**
 * A time-bounded change to some roads, or to one truck. It only affects
 * travel from startMinute, which is never before the minute it was injected,
 * so completed travel never changes.
 *
 * Road events (fog, accident, speed-limit) carry the roads they cover. A
 * breakdown carries none: its truck cannot leave `nodeId` from startMinute
 * (when it gets there) until endMinute (when it is repaired).
 */
export const DisruptionSchema = z
  .object({
    /** Chosen by the client, so a retried request is recognised. */
    id: z.uuid(),
    kind: DisruptionKindSchema,
    /** The fog belt, for fog and accidents. */
    zoneId: id.optional(),
    /** The rule's ID in the winter rules file, for a speed limit. */
    ruleId: slug.optional(),
    /** For a breakdown: the truck, where it stops and why. */
    vehicleId: id.optional(),
    nodeId: id.optional(),
    cause: BreakdownCauseSchema.optional(),
    /** Roads it covers, resolved by the server when the event is added. */
    edgeIds: z.array(id).max(64),
    /** Simulation minute the event was injected. */
    injectedMinute: z.number().min(0).max(1440),
    startMinute: minute,
    endMinute: minute,
    effect: FogEffectSchema,
    /** SHA-256 of the request, to tell a retry from a reused ID. */
    requestDigest: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict()
  .refine((d) => d.endMinute > d.startMinute, {
    message: "a disruption must end after it starts",
  })
  .refine(
    (d) =>
      d.kind === "breakdown"
        ? d.vehicleId !== undefined &&
          d.nodeId !== undefined &&
          d.cause !== undefined &&
          d.edgeIds.length === 0 &&
          d.effect.type === "closure"
        : d.edgeIds.length > 0 &&
          (d.kind === "speed-limit"
            ? d.ruleId !== undefined
            : d.zoneId !== undefined),
    {
      message:
        "a road event names its roads and its zone or rule; a breakdown names its truck, place and cause",
    },
  );

export const NetworkSnapshotSchema = z
  .object({
    locations: z.array(LocationSchema).min(1),
    warehouses: z.array(WarehouseSchema),
    skus: z.array(SkuSchema).min(1),
    vehicles: z.array(VehicleSchema),
    stock: z.array(StockSchema),
    orders: z.array(OrderSchema),
    shipments: z.array(ShipmentSchema),
    roads: RoadNetworkSchema,
    fogZones: z.array(FogZoneSchema),
    disruptions: z.array(DisruptionSchema).max(MAX_DISRUPTIONS),
  })
  .strict();

export const FixtureSchema = z
  .object({
    id: z.string().regex(/^[a-z][a-z0-9-]{0,40}$/),
    title: z.string().min(1),
    /** Where the numbers came from. Shown to users; every fixture is synthetic. */
    provenance: z.string().min(1),
    /** Wall-clock label for simulation minute 0, e.g. "05:00 IST". */
    clockStartLabel: z.string().min(1),
    snapshot: NetworkSnapshotSchema,
  })
  .strict();

export type Location = z.infer<typeof LocationSchema>;
export type Warehouse = z.infer<typeof WarehouseSchema>;
export type Sku = z.infer<typeof SkuSchema>;
export type Vehicle = z.infer<typeof VehicleSchema>;
export type Stock = z.infer<typeof StockSchema>;
export type Order = z.infer<typeof OrderSchema>;
export type Shipment = z.infer<typeof ShipmentSchema>;
export type Junction = z.infer<typeof JunctionSchema>;
export type RoadEdge = z.infer<typeof RoadEdgeSchema>;
export type RoadNetwork = z.infer<typeof RoadNetworkSchema>;
export type FogZone = z.infer<typeof FogZoneSchema>;
export type Disruption = z.infer<typeof DisruptionSchema>;
export type NetworkSnapshot = z.infer<typeof NetworkSnapshotSchema>;
export type Fixture = z.infer<typeof FixtureSchema>;

/** Per-SKU totals. total must stay constant for a run: units are never created or lost. */
export const InventorySummarySchema = z
  .object({
    skuId: id,
    available: count,
    reserved: count,
    stored: count,
    inTransit: count,
    delivered: count,
    total: count,
  })
  .strict();
export type InventorySummary = z.infer<typeof InventorySummarySchema>;

// ---- Runs API ----

export const RUN_TOKEN_HEADER = "x-run-token";

export const CreateRunRequestSchema = z
  .object({ fixture: z.string().min(1).max(64) })
  .strict();

// ---- Simulation clock ----

/** The simulation covers one day from the fixture's clock start. */
export const HORIZON_MINUTE = 1440;
/** Simulation minutes per real second. */
export const SIM_SPEEDS = [1, 5, 10, 30, 60] as const;
export const DEFAULT_SIM_SPEED = 10;
const speed = z.literal(SIM_SPEEDS);

/**
 * The clock is an anchor, not a ticking counter: at anchorAt it read
 * anchorMinute, and while running it advances `speed` minutes per second.
 * Nothing is written while it runs; any reader can compute the minute.
 */
export const ClockSchema = z
  .object({
    anchorMinute: z.number().min(0).max(HORIZON_MINUTE),
    anchorAt: z.iso.datetime(),
    speed,
    running: z.boolean(),
    /**
     * Set by "play until": the clock stops by itself at this minute, so a
     * guided demo halts exactly at a decision or a delivery. The run stays
     * marked running; it simply reads no later than this.
     */
    untilMinute: z.number().min(0).max(HORIZON_MINUTE).optional(),
  })
  .strict();
export type Clock = z.infer<typeof ClockSchema>;

export const RunEventSchema = z
  .object({
    seq: positive,
    kind: z.enum([
      "play",
      "pause",
      "speed",
      "reset",
      "departed",
      "arrived",
      "fog",
      "accident",
      "speed-limit",
      "breakdown",
      /** Another customer's order (simulated) set units aside at a warehouse. */
      "competing-order",
      /** A recovery plan was approved; receiptId names its receipt. */
      "approved",
    ]),
    /** Simulation minute the event happened at. */
    minute: z.number().min(0).max(HORIZON_MINUTE),
    /** Wall-clock time the server recorded it. */
    at: z.iso.datetime(),
    speed: speed.optional(),
    shipmentId: id.optional(),
    vehicleId: id.optional(),
    locationId: id.optional(),
    disruptionId: z.uuid().optional(),
    /** For a competing order: the units and SKU set aside at locationId. */
    units: positive.optional(),
    skuId: id.optional(),
    /** The client's ID for a competing order, so a retry is applied once. */
    eventId: z.uuid().optional(),
    /** For an approval: the proposal, the plan and the receipt. */
    planId: z.uuid().optional(),
    optionId: z.string().min(1).max(400).optional(),
    receiptId: z.uuid().optional(),
    /** The request that made the change, as in the API's logs. */
    requestId: z.string().min(1).optional(),
  })
  .strict();
export type RunEvent = z.infer<typeof RunEventSchema>;

export const ClockCommandSchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("play"),
      /** Stop by itself at this minute (after the current one). */
      untilMinute: z.number().int().min(1).max(HORIZON_MINUTE).optional(),
      expectedVersion: positive,
    })
    .strict(),
  z
    .object({
      action: z.enum(["pause", "reset"]),
      expectedVersion: positive,
    })
    .strict(),
  z
    .object({ action: z.literal("speed"), speed, expectedVersion: positive })
    .strict(),
]);
export type ClockCommand = z.infer<typeof ClockCommandSchema>;

/**
 * POST /runs/{id}/events. The server resolves the zone to roads and starts
 * the fog no earlier than the current simulation minute.
 */
export const FogEventRequestSchema = z
  .object({
    eventId: z.uuid(),
    /** Fog, or a pile-up that closes the same belt of road. */
    kind: z.enum(["fog", "accident"]),
    zoneId: id,
    startMinute: minute.max(HORIZON_MINUTE),
    endMinute: minute.max(HORIZON_MINUTE),
    effect: FogEffectSchema,
    expectedVersion: positive,
  })
  .strict()
  .refine((r) => r.endMinute > r.startMinute, {
    message: "fog must end after it starts",
  });
export type FogEventRequest = z.infer<typeof FogEventRequestSchema>;

/**
 * POST /runs/{id}/events with kind "speed-limit": a seasonal speed limit for
 * trucks from the winter rules file, from now to the end of the day. The
 * server works out the roads and slowdowns from the rule.
 */
export const SpeedLimitRequestSchema = z
  .object({
    eventId: z.uuid(),
    kind: z.literal("speed-limit"),
    ruleId: slug,
    expectedVersion: positive,
  })
  .strict();
export type SpeedLimitRequest = z.infer<typeof SpeedLimitRequestSchema>;

/**
 * POST /runs/{id}/events with kind "breakdown": a truck on its way breaks
 * down when it reaches nodeId, a node still ahead on its route. The server
 * works out when it gets there and how long the repair takes for the cause.
 */
export const BreakdownRequestSchema = z
  .object({
    eventId: z.uuid(),
    kind: z.literal("breakdown"),
    vehicleId: id,
    nodeId: id,
    cause: BreakdownCauseSchema,
    expectedVersion: positive,
  })
  .strict();
export type BreakdownRequest = z.infer<typeof BreakdownRequestSchema>;

/**
 * POST /runs/{id}/events with kind "competing-order": a simulated order from
 * another customer, outside this network, sets units aside (reserves them)
 * at a warehouse. Used to show what happens when a plan's stock is taken
 * before it is approved. The client chooses eventId, so a retry is applied once.
 */
export const CompetingOrderRequestSchema = z
  .object({
    eventId: z.uuid(),
    kind: z.literal("competing-order"),
    warehouseId: id,
    skuId: id,
    units: positive.max(10_000),
    expectedVersion: positive,
  })
  .strict();
export type CompetingOrderRequest = z.infer<typeof CompetingOrderRequestSchema>;

export const RunViewSchema = z
  .object({
    runId: z.uuid(),
    fixtureId: z.string(),
    title: z.string(),
    provenance: z.string(),
    clockStartLabel: z.string(),
    createdAt: z.iso.datetime(),
    expiresAt: z.iso.datetime(),
    stateVersion: positive,
    /** State below is settled up to this simulation minute; clients advance it locally. */
    settledMinute: z.number().min(0).max(HORIZON_MINUTE),
    clock: ClockSchema,
    horizonMinute: z.literal(HORIZON_MINUTE),
    /** Server time of this response, so clients can correct their own clock. */
    serverTime: z.iso.datetime(),
    snapshot: NetworkSnapshotSchema,
    inventory: z.array(InventorySummarySchema),
    events: z.array(RunEventSchema),
    /** Receipts of approved plans, oldest first. */
    receipts: z.array(ApprovalReceiptSchema),
  })
  .strict();
export type RunView = z.infer<typeof RunViewSchema>;

/** Returned once, at creation. The token is never shown again or stored in plain text. */
export const CreatedRunSchema = z
  .object({ token: z.string().min(32), run: RunViewSchema })
  .strict();
export type CreatedRun = z.infer<typeof CreatedRunSchema>;
