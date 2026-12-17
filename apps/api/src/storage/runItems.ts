import { z } from "zod";
import {
  NetworkSnapshotSchema,
  type NetworkSnapshot,
} from "../../../../packages/contracts/src/index";

/**
 * One run = one DynamoDB partition, PK=RUN#<id>:
 *   META                      run metadata, token hash, static network (locations, warehouses, SKUs)
 *   VEHICLE#<id>              one vehicle
 *   STOCK#<warehouse>#<sku>   units held at one site
 *   ORDER#<id>                one order
 *   SHIPMENT#<id>             one shipment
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
  })
  .strict();
export type RunMeta = z.infer<typeof RunMetaSchema>;

export interface StoredRun {
  meta: RunMeta;
  snapshot: NetworkSnapshot;
}

export type Item = Record<string, unknown> & { PK: string; SK: string };

export const runPk = (runId: string) => `RUN#${runId}`;

export function runToItems({ meta, snapshot }: StoredRun): Item[] {
  const PK = runPk(meta.runId);
  const base = { PK, expiresAt: meta.expiresAt };
  return [
    {
      ...base,
      SK: "META",
      meta,
      network: {
        locations: snapshot.locations,
        warehouses: snapshot.warehouses,
        skus: snapshot.skus,
      },
    },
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
  ];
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
  });
  if (!parsed.success) throw new CorruptRunError(runId, parsed.error.message);
  const parsedMeta = RunMetaSchema.safeParse(meta.meta);
  if (!parsedMeta.success) {
    throw new CorruptRunError(runId, parsedMeta.error.message);
  }
  return { meta: parsedMeta.data, snapshot: parsed.data };
}
