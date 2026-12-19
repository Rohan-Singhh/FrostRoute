/**
 * The bundled fixtures as plain data, before any check. Pure and small, so
 * the page can show a network as a run would start from it without shipping
 * the API's checks; loadFixture in ./fixtures parses and validates them.
 */
import winterCorridor from "../../../data/network.json";
import winterRoads from "../../../data/roads.json";
import fogScenario from "../../../data/scenarios/fog.json";
import handover from "../../../data/scenarios/handover.json";

const corridor = {
  ...winterCorridor,
  snapshot: {
    ...winterCorridor.snapshot,
    roads: winterRoads,
    fogZones: fogScenario.zones,
    disruptions: [],
  },
};

/** Rows of `base` replaced by the change with the same key, then new ones added. */
function replaced<T>(base: T[], changes: T[], key: (row: T) => string): T[] {
  const byKey = new Map(changes.map((c) => [key(c), c]));
  const out = base.map((row) => byKey.get(key(row)) ?? row);
  const known = new Set(base.map(key));
  return [...out, ...changes.filter((c) => !known.has(key(c)))];
}

/**
 * The corridor with the handover day's changes: Truck 1 starts at Agra and
 * Truck 4 passes the Etawah hub on its way to restock Kanpur DC, so a load
 * can be handed over to it there.
 */
const corridorHandover = {
  ...corridor,
  id: handover.id,
  title: handover.title,
  provenance: `${corridor.provenance} ${handover.provenance}`,
  snapshot: {
    ...corridor.snapshot,
    vehicles: replaced<{ id: string }>(
      corridor.snapshot.vehicles,
      handover.changes.vehicles,
      (v) => v.id,
    ),
    stock: replaced<{ warehouseId: string; skuId: string }>(
      corridor.snapshot.stock,
      handover.changes.stock,
      (r) => `${r.warehouseId}:${r.skuId}`,
    ),
    shipments: replaced<{ id: string }>(
      corridor.snapshot.shipments,
      handover.changes.shipments,
      (x) => x.id,
    ),
  },
};

/** The fixture every run starts from unless a day asks for another. */
export const DEFAULT_FIXTURE = "winter-corridor";
/** The variant the "A passing truck can help" day runs on. */
export const HANDOVER_FIXTURE = handover.id;

/** Every fixture a run can start from, by id, unchecked. */
export const FIXTURE_DATA: Record<string, unknown> = {
  [DEFAULT_FIXTURE]: corridor,
  [HANDOVER_FIXTURE]: corridorHandover,
};
