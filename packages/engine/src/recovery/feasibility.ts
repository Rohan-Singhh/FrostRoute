import {
  HORIZON_MINUTE,
  type NetworkSnapshot,
  type RecoveryOption,
  type Rejection,
  type StockMove,
  type Strategy,
} from "../../../contracts/src/index";

/**
 * Whether a plan can be carried out, with reasons a dispatcher can read.
 * Pure: everything is judged from the snapshot and the plan's start minute.
 */

/** Roads with a closure that has not ended by `fromMinute`, and when each reopens. */
export function closedRoads(
  s: NetworkSnapshot,
  fromMinute: number,
): Map<string, number> {
  const out = new Map<string, number>();
  for (const d of s.disruptions) {
    if (d.effect.type !== "closure" || d.endMinute <= fromMinute) continue;
    for (const id of d.edgeIds) {
      out.set(id, Math.max(out.get(id) ?? 0, d.endMinute));
    }
  }
  return out;
}

const roadName = (s: NetworkSnapshot, id: string) =>
  s.roads.edges.find((e) => e.id === id)?.name ?? id;

/**
 * A new route must not use a road that is closed, or announced to close,
 * at any time from the plan's start: only waiting may sit out a closure.
 */
export function routeRejections(
  s: NetworkSnapshot,
  route: readonly string[],
  fromMinute: number,
): Rejection[] {
  const closed = closedRoads(s, fromMinute);
  return route
    .filter((id) => closed.has(id))
    .map((id) => ({
      code: "road-closed" as const,
      message: `Uses ${roadName(s, id)}, which fog has closed.`,
      untilMinute: closed.get(id)!,
    }));
}

/** A plan must deliver within the simulated day, the horizon every plan is compared over. */
export function horizonRejections(eta: number): Rejection[] {
  return eta > HORIZON_MINUTE
    ? [
        {
          code: "after-horizon",
          message: "Would not arrive before the simulated day ends.",
        },
      ]
    : [];
}

/** Every stock move must find enough units in the state it takes them from. */
export function stockRejections(
  s: NetworkSnapshot,
  moves: readonly StockMove[],
): Rejection[] {
  const out: Rejection[] = [];
  const need = new Map<string, number>();
  for (const m of moves) {
    if (m.from === "in-transit") continue;
    const key = `${m.warehouseId}/${m.skuId}/${m.from}`;
    need.set(key, (need.get(key) ?? 0) + m.units);
  }
  for (const [key, units] of need) {
    const [warehouseId, skuId, state] = key.split("/") as [
      string,
      string,
      "available" | "reserved" | "stored",
    ];
    const row = s.stock.find(
      (r) => r.warehouseId === warehouseId && r.skuId === skuId,
    );
    const have = row?.[state] ?? 0;
    if (have < units) {
      const place =
        s.locations.find((l) => l.id === warehouseId)?.name ?? warehouseId;
      out.push({
        code: "stock-short",
        message: `${place} has ${have} units ${state}; the plan needs ${units}.`,
      });
    }
  }
  return out;
}

/** All the reasons a plan cannot be carried out; empty when it can. */
export function rejectionsFor(
  s: NetworkSnapshot,
  plan: {
    strategy: Strategy;
    changes: RecoveryOption["changes"];
    arrivals: RecoveryOption["arrivals"];
  },
): Rejection[] {
  const out: Rejection[] = [];
  for (const r of plan.changes.reroutes) {
    // Waiting keeps to the planned roads and holds until a closure lifts.
    if (plan.strategy !== "wait") {
      out.push(...routeRejections(s, r.route, r.fromMinute));
    }
  }
  for (const x of plan.changes.newShipments) {
    out.push(...routeRejections(s, x.route, x.departMinute));
  }
  out.push(...stockRejections(s, plan.changes.stockMoves));
  for (const a of plan.arrivals) out.push(...horizonRejections(a.eta));
  return out;
}
