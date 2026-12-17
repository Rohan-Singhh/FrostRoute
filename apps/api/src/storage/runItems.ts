import { z } from "zod";
import {
  ApprovalReceiptSchema,
  ClockSchema,
  HORIZON_MINUTE,
  NetworkSnapshotSchema,
  PlanProposalSchema,
  PlanApprovalMarkSchema,
  RunEventSchema,
  type ApprovalReceipt,
  type NetworkSnapshot,
  type PlanApprovalMark,
  type PlanProposal,
  type RunEvent,
} from "../../../../packages/contracts/src/index";

/**
 * One run = one DynamoDB partition, PK=RUN#<id>:
 *   META                      run metadata, token hash, clock, static network (locations, warehouses, SKUs, roads, fog zones)
 *   VEHICLE#<id>              one vehicle
 *   STOCK#<warehouse>#<sku>   units held at one site
 *   ORDER#<id>                one order
 *   SHIPMENT#<id>             one shipment
 *   DISRUPTION#<uuid>         one fog event and the roads it affects
 *   EVENT#<seq, 6 digits>     one entry of the run's history (clock commands, departures, arrivals)
 *   RECEIPT#<uuid>            one approval receipt, keyed by the client's idempotency key
 * Proposals of ranked recovery plans live in a partition of their own,
 * PK = RUN#<uuid>#PLANS, SK = PLAN#<uuid>, with their own expiry (and
 * `approval` once one of their plans is approved). Reading a run therefore
 * never reads its proposals: DynamoDB cannot filter a query on a key attribute.
 * Entities sit under `data` so their fields never collide with key attributes.
 * Every item carries expiresAt (epoch seconds) for DynamoDB TTL.
 */
export const RunMetaSchema = z
  .object({
    runId: z.uuid(),
    fixtureId: z.string().min(1),
    title: z.string(),
    provenance: z.string(),
    clockStartLabel: z.string(),
    createdAt: z.iso.datetime(),
    /** Epoch seconds, also the TTL attribute. */
    expiresAt: z.number().int().positive(),
    /** SHA-256 hex of the run token. The token itself is never stored. */
    tokenHash: z.string().regex(/^[0-9a-f]{64}$/),
    stateVersion: z.number().int().positive(),
    clock: ClockSchema,
    /** Vehicles, stock and shipments are settled up to this simulation minute. */
    settledMinute: z.number().min(0).max(HORIZON_MINUTE),
    /** Sequence number of the last stored event. */
    eventSeq: z.number().int().nonnegative(),
  })
  .strict();
export type RunMeta = z.infer<typeof RunMetaSchema>;

export interface StoredRun {
  meta: RunMeta;
  snapshot: NetworkSnapshot;
  /** Oldest first. */
  events: RunEvent[];
  /**
   * Approval receipts, oldest first. Written only by commitPlan, in the
   * same transaction as the change they record; saveRun never touches them.
   */
  receipts?: ApprovalReceipt[];
}

export type Item = Record<string, unknown> & { PK: string; SK: string };

export const runPk = (runId: string) => `RUN#${runId}`;

export const eventSk = (seq: number) => `EVENT#${String(seq).padStart(6, "0")}`;

export function metaItem({ meta, snapshot }: StoredRun): Item {
  return {
    PK: runPk(meta.runId),
    SK: "META",
    expiresAt: meta.expiresAt,
    meta,
    network: {
      locations: snapshot.locations,
      warehouses: snapshot.warehouses,
      skus: snapshot.skus,
      roads: snapshot.roads,
      fogZones: snapshot.fogZones,
    },
  };
}

/** Items that change as the simulation runs: vehicles, stock, orders, shipments and disruptions. */
export function entityItems({ meta, snapshot }: StoredRun): Item[] {
  const PK = runPk(meta.runId);
  const base = { PK, expiresAt: meta.expiresAt };
  return [
    ...snapshot.vehicles.map((v) => ({
      ...base,
      SK: `VEHICLE#${v.id}`,
      data: v,
    })),
    ...snapshot.stock.map((r) => ({
      ...base,
      SK: `STOCK#${r.warehouseId}#${r.skuId}`,
      data: r,
    })),
    ...snapshot.orders.map((o) => ({ ...base, SK: `ORDER#${o.id}`, data: o })),
    ...snapshot.shipments.map((x) => ({
      ...base,
      SK: `SHIPMENT#${x.id}`,
      data: x,
    })),
    ...snapshot.disruptions.map((d) => ({
      ...base,
      SK: `DISRUPTION#${d.id}`,
      data: d,
    })),
  ];
}

export function eventItems(run: StoredRun, events = run.events): Item[] {
  return events.map((e) => ({
    PK: runPk(run.meta.runId),
    SK: eventSk(e.seq),
    expiresAt: run.meta.expiresAt,
    data: e,
  }));
}

export const planSk = (planId: string) => `PLAN#${planId}`;
/** The partition holding a run's proposals, apart from the run itself. */
export const plansPk = (runId: string) => `${runPk(runId)}#PLANS`;

/**
 * A stored proposal. Its TTL is its own expiry, never later than the run's;
 * the proposal itself also carries the state version it was worked out at.
 */
export function planItem(proposal: PlanProposal, runExpiresAt: number): Item {
  const own = Math.ceil(Date.parse(proposal.expiresAt) / 1000);
  return {
    PK: plansPk(proposal.runId),
    SK: planSk(proposal.planId),
    expiresAt: Math.min(own, runExpiresAt),
    data: proposal,
  };
}

/** A proposal from its item; throws CorruptRunError when it does not match its schema. */
export function itemToPlan(
  runId: string,
  item: Record<string, unknown>,
): PlanProposal {
  const parsed = PlanProposalSchema.safeParse(item.data);
  if (!parsed.success) throw new CorruptRunError(runId, parsed.error.message);
  return parsed.data;
}

/** A stored proposal and, once one of its plans is approved, the mark saying so. */
export interface StoredPlan {
  proposal: PlanProposal;
  approval: PlanApprovalMark | null;
}

export function itemToStoredPlan(
  runId: string,
  item: Record<string, unknown>,
): StoredPlan {
  const proposal = itemToPlan(runId, item);
  if (item.approval === undefined) return { proposal, approval: null };
  const mark = PlanApprovalMarkSchema.safeParse(item.approval);
  if (!mark.success) throw new CorruptRunError(runId, mark.error.message);
  return { proposal, approval: mark.data };
}

export const receiptSk = (receiptId: string) => `RECEIPT#${receiptId}`;

/** An approval receipt, kept as long as its run. */
export function receiptItem(run: StoredRun, receipt: ApprovalReceipt): Item {
  return {
    PK: runPk(run.meta.runId),
    SK: receiptSk(receipt.receiptId),
    expiresAt: run.meta.expiresAt,
    data: receipt,
  };
}

export function runToItems(run: StoredRun): Item[] {
  return [metaItem(run), ...entityItems(run), ...eventItems(run)];
}

export class CorruptRunError extends Error {
  constructor(runId: string, detail: string) {
    super(`Stored run ${runId} is corrupt: ${detail}`);
    this.name = "CorruptRunError";
  }
}

/** Rebuilds a run from its partition. Returns null when there is no META item. */
export function itemsToRun(
  runId: string,
  items: Record<string, unknown>[],
): StoredRun | null {
  const meta = items.find((i) => i.SK === "META");
  if (!meta) return null;
  const pick = (prefix: string) =>
    items
      .filter((i) => typeof i.SK === "string" && i.SK.startsWith(prefix))
      .sort((a, b) => String(a.SK).localeCompare(String(b.SK)))
      .map((i) => i.data);
  const network = (meta.network ?? {}) as Record<string, unknown>;
  const parsed = NetworkSnapshotSchema.safeParse({
    locations: network.locations,
    warehouses: network.warehouses,
    skus: network.skus,
    vehicles: pick("VEHICLE#"),
    stock: pick("STOCK#"),
    orders: pick("ORDER#"),
    shipments: pick("SHIPMENT#"),
    roads: network.roads,
    // Runs stored before fog zones existed have none.
    fogZones: network.fogZones ?? [],
    disruptions: pick("DISRUPTION#"),
  });
  if (!parsed.success) throw new CorruptRunError(runId, parsed.error.message);
  const parsedMeta = RunMetaSchema.safeParse(meta.meta);
  if (!parsedMeta.success) {
    throw new CorruptRunError(runId, parsedMeta.error.message);
  }
  const events = RunEventSchema.array().safeParse(pick("EVENT#"));
  if (!events.success) throw new CorruptRunError(runId, events.error.message);
  const receipts = ApprovalReceiptSchema.array().safeParse(pick("RECEIPT#"));
  if (!receipts.success) {
    throw new CorruptRunError(runId, receipts.error.message);
  }
  const run: StoredRun = {
    meta: parsedMeta.data,
    snapshot: parsed.data,
    events: events.data,
  };
  if (receipts.data.length) {
    run.receipts = receipts.data.sort(
      (a, b) =>
        a.stateVersion.after - b.stateVersion.after ||
        a.receiptId.localeCompare(b.receiptId),
    );
  }
  return run;
}
