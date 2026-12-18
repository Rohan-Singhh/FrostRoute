import { z } from "zod";

/**
 * Recovery planning: the rate card that prices a plan, the named road
 * stretches tolls are priced by, and the costed options the engine returns.
 * Money is integer paise, time integer minutes, distance integer metres.
 * A negative amount is a cost the plan avoids.
 */

const id = z
  .string()
  .regex(/^[A-Z][A-Z0-9-]{0,31}$/, "IDs are uppercase letters, digits and -");
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

// ---- Rates --------------------------------------------------------------

export const RateSourceSchema = z
  .object({
    title: z.string().min(1),
    url: z.url(),
    /** Day the figure was read (YYYY-MM-DD). */
    seen: day,
  })
  .strict();
export type RateSource = z.infer<typeof RateSourceSchema>;

/**
 * sourced: a published figure.
 * derived: worked out by us from published figures, with the working in
 *   `derivation` (e.g. one plaza's fee divided by its length).
 * assumption: chosen by us, with the reasoning in `note`.
 * contract: a term of the demo's invented contracts.
 * unknown: no figure; any plan that needs it is priced as partial.
 * test: a round number for a hand-checkable test, never shown in the app.
 */
export const RateBasisSchema = z.enum([
  "sourced",
  "derived",
  "assumption",
  "contract",
  "unknown",
  "test",
]);
export type RateBasis = z.infer<typeof RateBasisSchema>;

/** What a rate is charged per. Quantities are counted in metres for km and minutes for hours. */
export const RateUnitSchema = z.enum([
  "km",
  "hour",
  "unit",
  "unit-day",
  "trip",
]);
export type RateUnit = z.infer<typeof RateUnitSchema>;

/** A rate the distance charge already covers. */
export const RunningCostSchema = z.enum(["fuel", "driver"]);

const rateFields = {
  label: z.string().min(1),
  unit: RateUnitSchema,
  /** Paise charged per `per` units, or null when the cost is unknown. */
  paise: z.number().int().nonnegative().nullable(),
  per: z.number().int().positive(),
  basis: RateBasisSchema,
  sources: z.array(RateSourceSchema),
  /** How the figure was reached, or why it is assumed or unknown. */
  note: z.string().min(1),
  /** For a derived figure: the sum, in one line ("₹385 ÷ 73.325 km …"). */
  derivation: z.string().min(1).optional(),
  /** How a charge is rounded, in plain words. */
  rounding: z.string().min(1),
  /** Quantity charged at nothing before the rate applies (metres, minutes, units or trips). */
  free: z.number().int().nonnegative(),
  /** Most this rate charges in one plan, in paise; null for no cap. */
  capPaise: z.number().int().nonnegative().nullable(),
};

type RateFields = {
  basis: RateBasis;
  paise: number | null;
  sources: unknown[];
  derivation?: string;
};
function rateChecks(r: RateFields, ctx: z.RefinementCtx) {
  if ((r.basis === "unknown") !== (r.paise === null)) {
    ctx.addIssue({
      code: "custom",
      message: "a rate is unknown exactly when it has no figure",
    });
  }
  if (
    (r.basis === "sourced" || r.basis === "derived") &&
    r.sources.length === 0
  ) {
    ctx.addIssue({
      code: "custom",
      message: "a sourced or derived rate names its sources",
    });
  }
  if ((r.basis === "derived") !== (r.derivation !== undefined)) {
    ctx.addIssue({
      code: "custom",
      message: "a rate has a derivation exactly when it is derived",
    });
  }
}

export const RateSchema = z.object(rateFields).strict().superRefine(rateChecks);
export type Rate = z.infer<typeof RateSchema>;

export const TollClassSchema = z
  .object({
    id: z.string().regex(/^[a-z][a-z0-9-]{0,40}$/),
    /**
     * Regular expression tested against "<ref> | <name>" of each named
     * stretch; the first class that matches prices the stretch.
     */
    match: z.string().min(1),
    rate: RateSchema,
  })
  .strict()
  .refine((t) => t.rate.unit === "km", { message: "tolls are per km" });
export type TollClass = z.infer<typeof TollClassSchema>;

export const RateCardSchema = z
  .object({
    id: z.string().regex(/^[a-z][a-z0-9-]{0,40}$/),
    title: z.string().min(1),
    note: z.string().min(1),
    /** Running cost per km driven. `includes` lists what it already covers. */
    distance: z
      .object({ ...rateFields, includes: z.array(RunningCostSchema).min(1) })
      .strict()
      .superRefine(rateChecks),
    /** Pay for extra driving time; null when the distance rate covers the driver. */
    driving: RateSchema.nullable(),
    /** Paid waiting while a truck holds. */
    waiting: RateSchema,
    /** Unloading and receiving units at a warehouse they were not meant for. */
    handling: RateSchema,
    /** Holding received units until they are used. */
    storage: RateSchema,
    /** Picking and loading units for a replacement dispatch. */
    dispatch: RateSchema,
    /** Fixed charge for sending a vehicle on an extra trip. */
    vehicle: RateSchema,
    /** Restocking units a plan takes from a warehouse that still needs them. */
    replenishment: RateSchema,
    /** Tolls by named stretch; null when the card prices no tolls. */
    tolls: z.array(TollClassSchema).min(1).nullable(),
    /** The rate comes from each order; this is how it is applied. */
    latePenalty: z
      .object({
        graceMinutes: z.number().int().nonnegative(),
        capPaise: z.number().int().nonnegative().nullable(),
        rounding: z.string().min(1),
        note: z.string().min(1),
      })
      .strict(),
  })
  .strict()
  .refine((c) => c.distance.unit === "km", {
    message: "the distance rate is per km",
  })
  .refine((c) => c.distance.includes.includes("fuel"), {
    // Fuel has no rate of its own, so it is charged exactly once: here.
    message: "the distance rate must cover fuel",
  })
  .refine((c) => c.distance.includes.includes("driver") === !c.driving, {
    message:
      "driving time has a rate exactly when the distance rate does not cover the driver",
  })
  .refine((c) => !c.driving || c.driving.unit === "hour", {
    message: "driving time is per hour",
  })
  .refine((c) => c.waiting.unit === "hour", {
    message: "waiting is per hour",
  });
export type RateCard = z.infer<typeof RateCardSchema>;

/** The rate keys of a card, for cost lines to point at. */
export const RATE_KEYS = [
  "distance",
  "driving",
  "waiting",
  "handling",
  "storage",
  "dispatch",
  "vehicle",
  "replenishment",
] as const;

// ---- Named road stretches ------------------------------------------------

export const RoadStretchSchema = z
  .object({
    ref: z.string(),
    name: z.string(),
    metres: z.number().int().positive(),
  })
  .strict();
export type RoadStretch = z.infer<typeof RoadStretchSchema>;

export const RoadStretchesSchema = z
  .object({
    source: z.string().min(1),
    capturedOn: day,
    edges: z.record(z.string(), z.array(RoadStretchSchema).min(1)),
  })
  .strict();
export type RoadStretches = z.infer<typeof RoadStretchesSchema>;

// ---- Costed options ----------------------------------------------------

export const CostKindSchema = z.enum([
  "distance",
  "driving",
  "waiting",
  "toll",
  "handling",
  "storage",
  "dispatch",
  "vehicle",
  "replenishment",
  "late-penalty",
]);
export type CostKind = z.infer<typeof CostKindSchema>;

export const QuantityUnitSchema = z.enum([
  "m",
  "min",
  "unit",
  "unit-day",
  "trip",
]);

export const CostLineSchema = z
  .object({
    kind: CostKindSchema,
    label: z.string().min(1),
    /**
     * Where the rate comes from: a rate card key ("distance"), "toll:<class>"
     * or "late-penalty:<order>".
     */
    rateKey: z.string().min(1),
    /** Incremental quantity: negative when the plan needs less than the original trip. */
    quantity: z.number().int(),
    unit: QuantityUnitSchema,
    /**
     * Paise per `ratePer` km for metres, per `ratePer` hours for minutes,
     * otherwise per `ratePer` of the unit; null when unknown.
     */
    ratePaise: z.number().int().nonnegative().nullable(),
    ratePer: z.number().int().positive(),
    /** Incremental paise; negative is avoided; null when the rate is unknown. */
    amountPaise: z.number().int().nullable(),
  })
  .strict();
export type CostLine = z.infer<typeof CostLineSchema>;

export const StrategySchema = z.enum([
  "wait",
  "detour",
  "substitute",
  "pickup",
  "split",
  /** A free truck drives to a broken-down one, takes its load and delivers it. */
  "rescue",
  /** Another warehouse supplies the order; a free truck brings the stuck load back. */
  "recover",
]);
export type Strategy = z.infer<typeof StrategySchema>;

export const RejectionSchema = z
  .object({
    code: z.enum([
      "road-closed",
      "after-horizon",
      "stock-short",
      "no-route",
      "invalid",
      /** The receiving warehouse has no room for the load. */
      "capacity",
      /** The warehouse or vehicle cannot hold this storage class. */
      "storage-class",
      /** Outside a warehouse's receiving or dispatch hours. */
      "closed-hours",
      /** No free vehicle where the plan needs one. */
      "no-vehicle",
      /** The warehouse may not fulfil other sites' orders, or the units are not interchangeable. */
      "not-substitutable",
      /** The warehouse does not stock the SKU the order needs. */
      "sku-mismatch",
      /** Another order with a hard deadline would be made late. */
      "deadline",
      /** The plan would not deliver the order in full. */
      "incomplete",
      /** The order must arrive in one delivery. */
      "not-divisible",
      /** A truck the plan needs is stuck on a closed road. */
      "stranded",
      /** A load cannot be handed over: not at an authorised hub, or it cannot get there. */
      "no-handover",
    ]),
    message: z.string().min(1),
    /** For a closed road: the minute it reopens, for the page to show as a time. */
    untilMinute: z.number().int().nonnegative().optional(),
  })
  .strict();
export type Rejection = z.infer<typeof RejectionSchema>;

export const RerouteSchema = z
  .object({
    shipmentId: id,
    vehicleId: id,
    /** The node the new route starts at: the next one the truck reaches, or where it holds. */
    fromNodeId: id,
    fromMinute: z.number().nonnegative(),
    /**
     * Road edges from fromNodeId to the shipment's destination (or to
     * destinationId when set). Empty when the truck is already there.
     */
    route: z.array(id).max(32),
    /**
     * Set when the plan diverts the load to a warehouse: the shipment ends
     * there, no longer serves its order, and its units land as receiveAs.
     */
    destinationId: id.optional(),
    receiveAs: z.enum(["available", "stored"]).optional(),
    /**
     * A stop on the new route where another shipment's load is handed over
     * to this truck: it leaves the hub (route[edgeIndex] starts there) no
     * earlier than `minute`, and no earlier than `minutes` after both it and
     * shipment fromShipmentId have arrived.
     */
    handover: z
      .object({
        hubId: id,
        edgeIndex: z.number().int().nonnegative(),
        fromShipmentId: id,
        minutes: z.number().int().nonnegative(),
        minute: z.number().nonnegative(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type Reroute = z.infer<typeof RerouteSchema>;

/**
 * Units a plan moves between stock states at a warehouse. A move from
 * "in-transit" happens when the shipment carrying the units arrives; every
 * other move happens when the plan is approved.
 */
export const StockMoveSchema = z
  .object({
    warehouseId: id,
    skuId: id,
    units: z.number().int().positive(),
    from: z.enum(["available", "reserved", "stored", "in-transit"]),
    to: z.enum(["available", "reserved", "stored", "in-transit"]),
  })
  .strict();
export type StockMove = z.infer<typeof StockMoveSchema>;

/** A shipment a plan would create. */
export const NewShipmentSchema = z
  .object({
    /** Absent for a relief trip that brings a stuck load back to a warehouse. */
    orderId: id.optional(),
    skuId: id,
    quantity: z.number().int().positive(),
    originId: id,
    destinationId: id,
    vehicleId: id,
    route: z.array(id).min(1).max(32),
    departMinute: z.number().int().nonnegative(),
    /** Units handed over at the origin hub and carried on another shipment's trip. */
    handoff: z
      .object({ fromShipmentId: id, carrierShipmentId: id })
      .strict()
      .optional(),
    /** A relief trip that collects a broken-down truck's load on the way. */
    collect: z
      .object({
        shipmentId: id,
        edgeIndex: z.number().int().nonnegative(),
        minutes: z.number().int().nonnegative(),
      })
      .strict()
      .optional(),
    /** At a warehouse destination, the stock state the units land in. */
    receiveAs: z.enum(["available", "stored"]).optional(),
  })
  .strict();
export type NewShipment = z.infer<typeof NewShipmentSchema>;

export const OptionArrivalSchema = z
  .object({
    orderId: id,
    /**
     * What the plan is measured against: for an order the plan recovers, its
     * arrival as dispatched with no disruptions; for another order the plan
     * only passes by (a passing truck's own load), its arrival without the plan.
     */
    plannedEta: z.number().int().nonnegative(),
    eta: z.number().int().nonnegative(),
    minutesLate: z.number().int().nonnegative(),
    plannedMinutesLate: z.number().int().nonnegative(),
  })
  .strict();
export type OptionArrival = z.infer<typeof OptionArrivalSchema>;

/**
 * The two halves of a warehouse substitution, as times and places a
 * dispatcher can check: the diverted load is unloaded and stored at one
 * warehouse, and another warehouse sends equivalent units to the customer.
 */
const StorageStepSchema = z
  .object({
    warehouseId: id,
    shipmentId: id,
    vehicleId: id,
    units: z.number().int().positive(),
    /** The truck reaches the warehouse. */
    arriveMinute: z.number().int().nonnegative(),
    /** Unloading starts: on arrival, or when receiving opens. */
    unloadStartMinute: z.number().int().nonnegative(),
    unloadMinutes: z.number().int().nonnegative(),
    storedDays: z.number().int().positive(),
    /** What happens to the stored units afterwards, in plain words. */
    disposition: z.string().min(1),
  })
  .strict();

const SupplyStepSchema = z
  .object({
    warehouseId: id,
    /** Null when the warehouse has no free truck (the plan is then ruled out). */
    vehicleId: id.nullable(),
    units: z.number().int().positive(),
    loadStartMinute: z.number().int().nonnegative(),
    loadMinutes: z.number().int().nonnegative(),
    departMinute: z.number().int().nonnegative(),
    arriveMinute: z.number().int().nonnegative(),
    route: z.array(id).min(1).max(32),
  })
  .strict();
export type SupplyStep = z.infer<typeof SupplyStepSchema>;

export const SubstitutionSchema = z
  .object({ storage: StorageStepSchema, supply: SupplyStepSchema })
  .strict();
export type Substitution = z.infer<typeof SubstitutionSchema>;

/**
 * A split delivery: the delayed load is stored as in a substitution, and two
 * warehouses each send part of the order on their own free trucks.
 */
export const SplitSchema = z
  .object({
    storage: StorageStepSchema,
    supplies: z.array(SupplyStepSchema).min(2).max(2),
  })
  .strict();
export type Split = z.infer<typeof SplitSchema>;

/**
 * A passing-truck pickup: the delayed truck takes its load to a hub, where
 * a truck already on its way elsewhere collects it, delivers it to the
 * customer and then carries on to its own destination.
 */
export const PickupSchema = z
  .object({
    hubId: id,
    cargo: z
      .object({
        shipmentId: id,
        vehicleId: id,
        units: z.number().int().positive(),
        /** The delayed truck reaches the hub. */
        arriveMinute: z.number().int().nonnegative(),
      })
      .strict(),
    carrier: z
      .object({
        shipmentId: id,
        vehicleId: id,
        /** The passing truck's own order, when its load is for a customer. */
        orderId: id.optional(),
        destinationId: id,
        units: z.number().int().positive(),
        arriveHubMinute: z.number().int().nonnegative(),
        /** Arrival at its own destination without the plan, and with it. */
        plannedArriveMinute: z.number().int().nonnegative(),
        arriveMinute: z.number().int().nonnegative(),
      })
      .strict(),
    /** Moving the load across: it starts once both trucks are at the hub. */
    transfer: z
      .object({
        startMinute: z.number().int().nonnegative(),
        unloadMinutes: z.number().int().nonnegative(),
        loadMinutes: z.number().int().nonnegative(),
        endMinute: z.number().int().nonnegative(),
      })
      .strict(),
    /** The picked-up load reaches the customer. */
    deliverMinute: z.number().int().nonnegative(),
    /** What the passing truck carries on each part of its new trip. */
    legs: z
      .array(
        z
          .object({
            fromId: id,
            toId: id,
            units: z.number().int().nonnegative(),
            grams: z.number().int().nonnegative(),
            litres: z.number().int().nonnegative(),
          })
          .strict(),
      )
      .min(1),
    capacityGrams: z.number().int().positive(),
    capacityLitres: z.number().int().positive(),
  })
  .strict();
export type Pickup = z.infer<typeof PickupSchema>;

/**
 * Something the dispatcher must accept explicitly before the plan can be
 * approved: another order with a soft deadline would arrive late. Its
 * penalty is already in the plan's costs.
 */
/**
 * A relief run to a broken-down truck: a free truck drives from its
 * warehouse to where the truck stopped, the load is moved across by hand
 * (and the e-way bill's vehicle number updated), and the relief truck either
 * delivers it to the customer (rescue) or brings it back to its warehouse
 * while another warehouse supplies the customer (recover).
 */
export const RescueSchema = z
  .object({
    siteId: id,
    broken: z
      .object({
        vehicleId: id,
        shipmentId: id,
        cause: z.enum(["tyre-burst", "battery", "engine"]),
        units: z.number().int().positive(),
        /** The truck stops at the site, and is repaired. */
        stopMinute: z.number().int().nonnegative(),
        repairedMinute: z.number().int().nonnegative(),
      })
      .strict(),
    relief: z
      .object({
        vehicleId: id,
        fromWarehouseId: id,
        departMinute: z.number().int().nonnegative(),
        arriveSiteMinute: z.number().int().nonnegative(),
        /** Where it takes the load: the customer, or back to a warehouse. */
        toId: id,
        arriveMinute: z.number().int().nonnegative(),
        route: z.array(id).min(1).max(32),
      })
      .strict(),
    transfer: z
      .object({
        startMinute: z.number().int().nonnegative(),
        minutes: z.number().int().nonnegative(),
        endMinute: z.number().int().nonnegative(),
      })
      .strict(),
    /** For recover: the warehouse that supplies the order instead. */
    supply: SupplyStepSchema.optional(),
  })
  .strict();
export type Rescue = z.infer<typeof RescueSchema>;

export const ApprovalSchema = z
  .object({
    code: z.literal("soft-deadline"),
    orderId: id,
    /** Minutes past the deadline with the plan. */
    minutesLate: z.number().int().positive(),
    /** Minutes the plan adds to that lateness. */
    addedMinutes: z.number().int().positive(),
    penaltyPaise: z.number().int().nonnegative(),
    message: z.string().min(1),
  })
  .strict();
export type Approval = z.infer<typeof ApprovalSchema>;

export const RecoveryOptionSchema = z
  .object({
    id: z.string().min(1),
    strategy: StrategySchema,
    /** Plain-language name, e.g. "Wait at Etawah transfer hub until the road reopens". */
    title: z.string().min(1),
    orderIds: z.array(id).min(1),
    changes: z
      .object({
        reroutes: z.array(RerouteSchema),
        newShipments: z.array(NewShipmentSchema),
        stockMoves: z.array(StockMoveSchema),
      })
      .strict(),
    arrivals: z.array(OptionArrivalSchema).min(1),
    /** Time spent holding for a closure, from the plan's start. */
    waitingMinutes: z.number().int().nonnegative(),
    costs: z.array(CostLineSchema),
    /** Sum of the known amounts. */
    totalPaise: z.number().int(),
    /** Some amount is unknown, so the total is incomplete. */
    partial: z.boolean(),
    feasible: z.boolean(),
    rejections: z.array(RejectionSchema),
    /** Things the dispatcher should know that do not rule the plan out. */
    warnings: z.array(z.string()),
    /** For a warehouse substitution: where the load is stored and who supplies the order. */
    substitution: SubstitutionSchema.optional(),
    /** For a split delivery: where the load is stored and the two supplies. */
    split: SplitSchema.optional(),
    /** For a passing-truck pickup: the handover, the trip and the load on each leg. */
    pickup: PickupSchema.optional(),
    /** For a rescue or a recovery: the relief run to a broken-down truck. */
    rescue: RescueSchema.optional(),
    /** What must be accepted explicitly before approval; empty for most plans. */
    approvals: z.array(ApprovalSchema),
  })
  .strict();
export type RecoveryOption = z.infer<typeof RecoveryOptionSchema>;

export const RecoveryComparisonSchema = z
  .object({
    orderId: id,
    /** Simulation minute the options were worked out at. */
    minute: z.number().nonnegative(),
    /** Feasible options cheapest first, then rejected ones. */
    options: z.array(RecoveryOptionSchema),
    recommendedId: z.string().nullable(),
    /** Some feasible option has an unknown cost, so the ranking may change. */
    partial: z.boolean(),
    /** What the recommendation saves against each other feasible option. */
    savings: z.array(
      z
        .object({
          optionId: z.string(),
          paise: z.number().int(),
          partial: z.boolean(),
        })
        .strict(),
    ),
    /** Alternative routes found before the best were kept. */
    routesConsidered: z.number().int().nonnegative(),
    /** Kinds of plan that were checked and do not apply here, and why, in plain words. */
    notOffered: z.array(
      z
        .object({ strategy: StrategySchema, reason: z.string().min(1) })
        .strict(),
    ),
  })
  .strict();
export type RecoveryComparison = z.infer<typeof RecoveryComparisonSchema>;

// ---- Warehouse operations -------------------------------------------------

/** One operating figure, with where it came from (same bases as rates). */
export const OpsFigureSchema = z
  .object({
    value: z.number().int().nonnegative(),
    basis: RateBasisSchema.exclude(["unknown", "contract"]),
    sources: z.array(RateSourceSchema),
    note: z.string().min(1),
  })
  .strict()
  .refine(
    (f) =>
      f.basis === "assumption" || f.basis === "test" || f.sources.length > 0,
    {
      message: "a sourced figure names its sources",
    },
  );
export type OpsFigure = z.infer<typeof OpsFigureSchema>;

/** One breakdown cause: how long the truck stands before it can move again. */
export const BreakdownCauseOpsSchema = z
  .object({
    label: z.string().min(1),
    repairMinutes: z.number().int().positive(),
    basis: RateBasisSchema.exclude(["unknown", "contract"]),
    note: z.string().min(1),
    sources: z.array(RateSourceSchema),
  })
  .strict();

/**
 * Truck breakdowns: how long each cause keeps a truck standing, and how a
 * load is moved to a relief truck at the roadside (by hand, then the e-way
 * bill's vehicle number is updated).
 */
export const BreakdownOpsSchema = z
  .object({
    id: z.string().regex(/^[a-z][a-z0-9-]{0,40}$/),
    title: z.string().min(1),
    note: z.string().min(1),
    causes: z
      .object({
        "tyre-burst": BreakdownCauseOpsSchema,
        battery: BreakdownCauseOpsSchema,
        engine: BreakdownCauseOpsSchema,
      })
      .strict(),
    transshipSecondsPerUnit: OpsFigureSchema,
    paperworkMinutes: OpsFigureSchema,
  })
  .strict();
export type BreakdownOps = z.infer<typeof BreakdownOpsSchema>;

/** Seasonal speed limits and what is known about pile-ups, with sources. */
export const WinterRulesSchema = z
  .object({
    id: z.string().regex(/^[a-z][a-z0-9-]{0,40}$/),
    title: z.string().min(1),
    note: z.string().min(1),
    rules: z.array(
      z
        .object({
          id: z.string().regex(/^[a-z][a-z0-9-]{0,40}$/),
          title: z.string().min(1),
          authority: z.string().min(1),
          limitKmh: z.number().int().positive(),
          edgeIds: z.array(z.string().min(1)).min(1),
          basis: RateBasisSchema.exclude(["unknown", "contract"]),
          note: z.string().min(1),
          sources: z.array(RateSourceSchema).min(1),
        })
        .strict(),
    ),
    accident: z
      .object({
        defaultHours: z.number().int().positive(),
        note: z.string().min(1),
        sources: z.array(RateSourceSchema).min(1),
      })
      .strict(),
  })
  .strict();
export type WinterRules = z.infer<typeof WinterRulesSchema>;

/**
 * How warehouses handle a substitution: how long loads take to unload and
 * load, how long a diverted load is stored, and what then happens to it.
 * Opening hours are each warehouse's receiving window in the network.
 */
export const WarehouseOpsSchema = z
  .object({
    id: z.string().regex(/^[a-z][a-z0-9-]{0,40}$/),
    title: z.string().min(1),
    note: z.string().min(1),
    /** Seconds to unload and receive one unit of a diverted load. */
    unloadSecondsPerUnit: OpsFigureSchema,
    /** Seconds to pick and load one unit for a replacement dispatch. */
    loadSecondsPerUnit: OpsFigureSchema,
    /** Days a diverted load is stored (charged per unit-day), at least one. */
    storageDays: OpsFigureSchema.refine((f) => f.value >= 1, {
      message: "a stored load is held for at least a day",
    }),
    /** What the storing warehouse does with the load afterwards. */
    disposition: z
      .object({
        kind: z.enum(["use-locally", "return-to-origin"]),
        text: z.string().min(1),
      })
      .strict(),
  })
  .strict();
export type WarehouseOps = z.infer<typeof WarehouseOpsSchema>;

// ---- Previewing a plan --------------------------------------------------

const stockState = z
  .object({
    available: z.number().int().nonnegative(),
    reserved: z.number().int().nonnegative(),
    stored: z.number().int().nonnegative(),
  })
  .strict();

/**
 * What approving a plan would do, worked out on a copy of the run: stock at
 * each warehouse now and at the end of the day, with and without the plan,
 * and the deliveries the plan makes.
 */
export const PlanPreviewSchema = z
  .object({
    optionId: z.string().min(1),
    minute: z.number().nonnegative(),
    /** Simulation minute the "after" figures are taken at. */
    untilMinute: z.number().int().nonnegative(),
    stock: z.array(
      z
        .object({
          warehouseId: id,
          skuId: id,
          now: stockState,
          /** End of the day if nothing is approved. */
          without: stockState,
          /** End of the day with the plan. */
          with: stockState,
        })
        .strict(),
    ),
    deliveries: z.array(
      z
        .object({
          shipmentId: id,
          orderId: id.optional(),
          destinationId: id,
          units: z.number().int().positive(),
          minute: z.number().int().nonnegative(),
          /** handed-over: the load reached a hub, where another truck takes it on. */
          receiveAs: z.enum(["available", "stored", "customer", "handed-over"]),
        })
        .strict(),
    ),
    /** Units in the whole network, before and after: always equal. */
    totalUnits: z
      .object({ before: z.number().int(), after: z.number().int() })
      .strict(),
  })
  .strict();
export type PlanPreview = z.infer<typeof PlanPreviewSchema>;

// ---- Plan proposals: POST /runs/{id}/plans ------------------------------

/** Most a what-if late penalty may be: Rs 1,00,000 an hour. */
export const MAX_PENALTY_PAISE_PER_HOUR = 10_000_000;

/** Every possible plan kept per order, best first; the rest are counted, not shown. */
export const MAX_PLANS_PER_ORDER = 12;

/** How long a stored proposal can be approved for, in real seconds. */
export const PLAN_TTL_SECONDS = 15 * 60;

/** A what-if late penalty for one order, in place of its contract rate. */
export const PenaltyOverrideSchema = z
  .object({
    orderId: id,
    paisePerHour: z
      .number()
      .int()
      .nonnegative()
      .max(MAX_PENALTY_PAISE_PER_HOUR),
  })
  .strict();
export type PenaltyOverride = z.infer<typeof PenaltyOverrideSchema>;

/**
 * The body of POST /runs/{id}/plans. The plans are worked out from the run
 * as it stands at the current minute; `expectedVersion` names the state the
 * dispatcher is looking at, and `penalties` changes late penalties for a
 * what-if comparison only (they are never written to the run).
 */
export const PlanRequestSchema = z
  .object({
    expectedVersion: z.number().int().positive(),
    penalties: z.array(PenaltyOverrideSchema).max(10).optional(),
  })
  .strict()
  .refine(
    (r) =>
      new Set((r.penalties ?? []).map((p) => p.orderId)).size ===
      (r.penalties ?? []).length,
    { message: "one penalty per order" },
  );
export type PlanRequest = z.infer<typeof PlanRequestSchema>;

/**
 * One place where a plan changes what a truck does: a new route from a node
 * (via the named places listed), a load stored at a warehouse or handed over
 * at a hub instead of reaching its old destination, a load collected at a
 * hub, or units loaded and delivered by a replacement trip.
 */
export const PlanStopSchema = z
  .object({
    vehicleId: id,
    nodeId: id,
    action: z.enum([
      "new-route",
      "store",
      "hand-over",
      "collect",
      "load",
      "deliver",
      /** A broken-down truck waits with its load for a relief truck. */
      "stranded",
      /** A relief truck leaves its warehouse empty. */
      "set-off",
      /** A relief truck unloads a recovered load back at a warehouse. */
      "return",
    ]),
    units: z.number().int().nonnegative(),
    /** For store and hand-over: where the load was going before. */
    insteadOfId: id.optional(),
    /** For new-route: named places and junctions the new route passes. */
    via: z.array(id).optional(),
  })
  .strict();
export type PlanStop = z.infer<typeof PlanStopSchema>;

/**
 * A plan against waiting, the do-nothing baseline: what it costs less (a
 * negative amount costs more). Definitive only when neither total has an
 * unknown cost; otherwise it compares known costs only.
 */
export const BaselineSavingSchema = z
  .object({
    optionId: z.string().min(1),
    paise: z.number().int(),
    definitive: z.boolean(),
  })
  .strict();
export type BaselineSaving = z.infer<typeof BaselineSavingSchema>;

/** Why no plan can be carried out, for a dispatcher to review. */
export const DispatchReviewSchema = z
  .object({
    message: z.string().min(1),
    /** Each distinct reason the plans were ruled out, or do not apply. */
    constraints: z.array(z.string().min(1)).min(1),
  })
  .strict();
export type DispatchReview = z.infer<typeof DispatchReviewSchema>;

/** The plans for one order at risk, ranked, with what each would change. */
export const OrderPlansSchema = z
  .object({
    comparison: RecoveryComparisonSchema,
    /** The waiting plan when it is possible: the baseline savings are measured from. */
    baselineId: z.string().nullable(),
    againstBaseline: z.array(BaselineSavingSchema),
    /** Set when every plan evaluated was ruled out. */
    review: DispatchReviewSchema.nullable(),
    /** Stock and deliveries each possible plan would produce by the end of the day. */
    previews: z.array(PlanPreviewSchema),
    stops: z.array(
      z
        .object({ optionId: z.string().min(1), stops: z.array(PlanStopSchema) })
        .strict(),
    ),
    /** Lower-ranked plans left out to keep the list bounded. */
    omitted: z.number().int().nonnegative(),
  })
  .strict();
export type OrderPlans = z.infer<typeof OrderPlansSchema>;

/**
 * A stored proposal: every order at risk, its ranked plans and what they
 * would do, worked out from one frozen copy of the run. A later approval
 * names planId and one option, and is checked again against the run then.
 */
export const PlanProposalSchema = z
  .object({
    planId: z.uuid(),
    runId: z.uuid(),
    /** The request that worked it out, as in the API's logs. */
    requestId: z.string().min(1),
    /** The run's state version the plans were worked out from. */
    stateVersion: z.number().int().positive(),
    /** Simulation minute the plans were worked out at. */
    minute: z.number().nonnegative(),
    createdAt: z.iso.datetime(),
    /** After this the proposal cannot be approved; work the plans out again. */
    expiresAt: z.iso.datetime(),
    rateCardId: z.string().min(1),
    /** What-if late penalties used in place of the orders' own; empty for none. */
    penalties: z.array(PenaltyOverrideSchema),
    /** Plans evaluated across every order, ruled-out ones included. */
    evaluated: z.number().int().nonnegative(),
    orders: z.array(OrderPlansSchema),
  })
  .strict();
export type PlanProposal = z.infer<typeof PlanProposalSchema>;

// ---- Approving a plan: POST /runs/{id}/plans/{planId}/approve -----------

/**
 * The body of an approval. `idempotencyKey` is chosen by the client and
 * becomes the receipt's ID: sending the same body again returns the first
 * result instead of approving twice. `expectedVersion` is the run version
 * the dispatcher is looking at. `acceptedApprovals` lists the orders whose
 * soft-deadline lateness the dispatcher explicitly accepts.
 */
export const ApproveRequestSchema = z
  .object({
    idempotencyKey: z.uuid(),
    optionId: z.string().min(1).max(400),
    expectedVersion: z.number().int().positive(),
    acceptedApprovals: z.array(id).max(10).optional(),
  })
  .strict();
export type ApproveRequest = z.infer<typeof ApproveRequestSchema>;

const stockAt = z
  .object({
    available: z.number().int().nonnegative(),
    reserved: z.number().int().nonnegative(),
    stored: z.number().int().nonnegative(),
  })
  .strict();

/**
 * What an approval did, stored in the same transaction as the change itself
 * and returned again for an identical retry. Times are simulation minutes;
 * money is paise, as re-checked at the moment of approval.
 */
export const ApprovalReceiptSchema = z
  .object({
    /** The client's idempotency key. */
    receiptId: z.uuid(),
    runId: z.uuid(),
    planId: z.uuid(),
    optionId: z.string().min(1),
    strategy: StrategySchema,
    title: z.string().min(1),
    /** The orders the plan recovers. */
    orderIds: z.array(id).min(1),
    /** The approving request, as in the API's logs. */
    requestId: z.string().min(1),
    /** The request that worked the plans out. */
    proposalRequestId: z.string().min(1),
    /** SHA-256 of the approval request, to tell a retry from a reused key. */
    requestDigest: z.string().regex(/^[0-9a-f]{64}$/),
    approvedAt: z.iso.datetime(),
    /** Simulation minute the plan was checked again and applied at. */
    minute: z.number().int().nonnegative(),
    proposalMinute: z.number().nonnegative(),
    proposalStateVersion: z.number().int().positive(),
    stateVersion: z
      .object({
        before: z.number().int().positive(),
        after: z.number().int().positive(),
      })
      .strict(),
    /** Orders whose soft-deadline lateness was accepted explicitly. */
    acceptedApprovals: z.array(id),
    /** Arrivals as checked at approval. */
    arrivals: z.array(OptionArrivalSchema).min(1),
    totalPaise: z.number().int(),
    partial: z.boolean(),
    /** The same plan's total when it was proposed. */
    proposedTotalPaise: z.number().int(),
    /** Shipments the approval changed or created. */
    shipmentIds: z.array(id),
    /** Stock set aside now: units move only when a truck loads or arrives. */
    reservations: z.array(StockMoveSchema),
    /** Moves that happen later, when a diverted load arrives. */
    onArrival: z.array(StockMoveSchema),
    /** Every stock row the approval changed, before and after. */
    stock: z.array(
      z
        .object({ warehouseId: id, skuId: id, before: stockAt, after: stockAt })
        .strict(),
    ),
  })
  .strict();
export type ApprovalReceipt = z.infer<typeof ApprovalReceiptSchema>;

/** Marks a stored proposal as used: one proposal is approved at most once. */
export const PlanApprovalMarkSchema = z
  .object({
    receiptId: z.uuid(),
    optionId: z.string().min(1),
    approvedAt: z.iso.datetime(),
  })
  .strict();
export type PlanApprovalMark = z.infer<typeof PlanApprovalMarkSchema>;
