import { z } from "zod";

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
  })
  .strict()
  .refine((o) => o.deadlineMinute > o.earliestMinute, {
    message: "deadline must be after the earliest delivery minute",
  });

/**
 * A physical movement of units for an order. planned = reserved at the origin,
 * in-transit = on the vehicle, delivered = at the customer.
 */
export const ShipmentSchema = z
  .object({
    id,
    orderId: id,
    skuId: id,
    quantity: positive,
    originId: id,
    destinationId: id,
    vehicleId: id,
    status: z.enum(["planned", "in-transit", "delivered"]),
  })
  .strict();

export const NetworkSnapshotSchema = z
  .object({
    locations: z.array(LocationSchema).min(1),
    warehouses: z.array(WarehouseSchema),
    skus: z.array(SkuSchema).min(1),
    vehicles: z.array(VehicleSchema),
    stock: z.array(StockSchema),
    orders: z.array(OrderSchema),
    shipments: z.array(ShipmentSchema),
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
    snapshot: NetworkSnapshotSchema,
    inventory: z.array(InventorySummarySchema),
  })
  .strict();
export type RunView = z.infer<typeof RunViewSchema>;

/** Returned once, at creation. The token is never shown again or stored in plain text. */
export const CreatedRunSchema = z
  .object({ token: z.string().min(32), run: RunViewSchema })
  .strict();
export type CreatedRun = z.infer<typeof CreatedRunSchema>;
