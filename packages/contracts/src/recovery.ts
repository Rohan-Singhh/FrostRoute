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
 * sourced: a published figure (or one derived only from published figures).
 * assumption: chosen by us, with the reasoning in `note`.
 * contract: a term of the demo's invented contracts.
 * unknown: no figure; any plan that needs it is priced as partial.
 * test: a round number for a hand-checkable test, never shown in the app.
 */
export const RateBasisSchema = z.enum([
  "sourced",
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
};
function rateChecks(r: RateFields, ctx: z.RefinementCtx) {
  if ((r.basis === "unknown") !== (r.paise === null)) {
    ctx.addIssue({
      code: "custom",
      message: "a rate is unknown exactly when it has no figure",
    });
  }
  if (r.basis === "sourced" && r.sources.length === 0) {
    ctx.addIssue({
      code: "custom",
      message: "a sourced rate names its sources",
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
    /** Road edges from fromNodeId to the shipment's destination. */
    route: z.array(id).min(1).max(32),
  })
  .strict();
export type Reroute = z.infer<typeof RerouteSchema>;

/** Units a plan moves between stock states at a warehouse. */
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
    orderId: id,
    skuId: id,
    quantity: z.number().int().positive(),
    originId: id,
    destinationId: id,
    vehicleId: id,
    route: z.array(id).min(1).max(32),
    departMinute: z.number().int().nonnegative(),
  })
  .strict();
export type NewShipment = z.infer<typeof NewShipmentSchema>;

export const OptionArrivalSchema = z
  .object({
    orderId: id,
    /** Arrival as dispatched, with no disruptions: what the plan is measured against. */
    plannedEta: z.number().int().nonnegative(),
    eta: z.number().int().nonnegative(),
    minutesLate: z.number().int().nonnegative(),
    plannedMinutesLate: z.number().int().nonnegative(),
  })
  .strict();
export type OptionArrival = z.infer<typeof OptionArrivalSchema>;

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
  })
  .strict();
export type RecoveryComparison = z.infer<typeof RecoveryComparisonSchema>;
