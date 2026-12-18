import {
  HORIZON_MINUTE,
  type NetworkSnapshot,
  type PlanPreview,
  type RecoveryOption,
  type Rejection,
  type Shipment,
  type WarehouseOps,
} from "../../../contracts/src/index";
import { routeTimeline } from "../movement";
import { advanceTo } from "../simulate";
import { summarizeInventory, validateNetwork } from "../state";
import { rejectionsFor, type PlanChanges } from "./feasibility";
import { orderRecovery, type RecoveryContext } from "./options";

/**
 * Carrying out a recovery plan, purely: the snapshot it is given is never
 * changed. `applyPlan` returns the snapshot as it would be the moment the plan
 * is approved; `previewPlan` also runs both futures to the end of the day so
 * a dispatcher can see every stock movement before anything is committed.
 * Storage and approval (a version-checked write) belong to the API.
 */

export type ApplyResult =
  | {
      ok: true;
      snapshot: NetworkSnapshot;
      /** Shipments the plan changed or created. */
      shipmentIds: string[];
    }
  | { ok: false; rejections: Rejection[] };

const invalid = (message: string): ApplyResult => ({
  ok: false,
  rejections: [{ code: "invalid", message }],
});

/** The next free shipment ID: SHP-<one more than the highest number used>. */
export function nextShipmentId(s: NetworkSnapshot): string {
  const used = s.shipments
    .map((x) => /^SHP-(\d+)$/.exec(x.id)?.[1])
    .filter((n): n is string => n !== undefined)
    .map(Number);
  return `SHP-${Math.max(0, ...used) + 1}`;
}

/**
 * How many of a shipment's roads lie behind a node it reaches at a minute:
 * the roads driven before the plan's start. Null when the shipment is not at
 * that node then, so the plan no longer matches where the truck is.
 */
function roadsBefore(
  s: NetworkSnapshot,
  x: Shipment,
  nodeId: string,
  minute: number,
): number | null {
  if (x.status === "planned" || minute <= x.departMinute) {
    return nodeId === x.originId ? 0 : null;
  }
  const t = routeTimeline(s, x);
  const count = t.legs.filter((l) => l.endMinute <= minute + 1e-6).length;
  const at = count === 0 ? x.originId : t.legs[count - 1]!.toNode;
  if (at !== nodeId) return null;
  // Not yet set off along the next road, unless it starts exactly now.
  const next = t.legs[count];
  if (next && next.startMinute < minute - 1e-6) return null;
  return count;
}

/**
 * The snapshot with a plan's changes made, as at approval: reroutes and
 * diversions take effect from the plan's start node (a passing truck also
 * holds at the hub for a handover), stock moves out of
 * available or reserved happen now, new shipments are planned (their units
 * reserved at the origin) and depart at their minute. Moves out of in-transit
 * happen later, when the diverted load arrives. The plan is checked again
 * against this snapshot first, and the result must pass validateNetwork and
 * hold exactly the same units, or nothing is applied.
 */
export function applyPlan(
  input: NetworkSnapshot,
  plan: PlanChanges,
  ops?: WarehouseOps,
): ApplyResult {
  const rejections = rejectionsFor(input, plan, ops);
  if (rejections.length) return { ok: false, rejections };

  const s = structuredClone(input);
  const changed: string[] = [];

  for (const r of plan.changes.reroutes) {
    const x = s.shipments.find((sh) => sh.id === r.shipmentId);
    if (!x || x.status === "delivered") {
      return invalid(`Shipment ${r.shipmentId} can no longer be changed.`);
    }
    const before = roadsBefore(s, x, r.fromNodeId, r.fromMinute);
    if (before === null) {
      return invalid(`${x.vehicleId} is no longer where this plan starts.`);
    }
    const old = routeTimeline(s, x);
    x.route = [...x.route.slice(0, before), ...r.route];
    x.notBefore = [
      ...(x.notBefore ?? []),
      { edgeIndex: before, minute: r.fromMinute },
      // A stop on the new route where another load is handed over.
      ...(r.handover
        ? [
            {
              edgeIndex: before + r.handover.edgeIndex,
              minute: r.handover.minute,
              handover: {
                shipmentId: r.handover.fromShipmentId,
                minutes: r.handover.minutes,
              },
            },
          ]
        : []),
    ];
    if (r.destinationId !== undefined) {
      x.destinationId = r.destinationId;
      if (x.orderId !== undefined) x.divertedFromOrderId = x.orderId;
      delete x.orderId;
      // At a hub the load is handed over, not received into stock.
      if (s.warehouses.some((w) => w.locationId === r.destinationId)) {
        x.receiveAs = r.receiveAs ?? "available";
      } else {
        delete x.receiveAs;
      }
    }
    if (!x.route.length) return invalid(`${x.id} would have no roads left.`);
    // Travel already done must not change.
    const now = routeTimeline(s, x);
    for (let i = 0; i < before; i++) {
      if (Math.abs(now.legs[i]!.endMinute - old.legs[i]!.endMinute) > 1e-6) {
        return invalid(`The plan would change ${x.id}'s travel so far.`);
      }
    }
    changed.push(x.id);
  }

  for (const m of plan.changes.stockMoves) {
    if (m.from === "in-transit") {
      // Carried out by the arrival of the shipment diverted there.
      const carried = plan.changes.reroutes.some(
        (r) =>
          r.destinationId === m.warehouseId &&
          s.shipments.find((x) => x.id === r.shipmentId)?.skuId === m.skuId,
      );
      if (!carried) return invalid("A stock move has no shipment to make it.");
      continue;
    }
    if (m.to === "in-transit") {
      return invalid("Units go in transit only by departing on a shipment.");
    }
    const row = s.stock.find(
      (r) => r.warehouseId === m.warehouseId && r.skuId === m.skuId,
    );
    if (!row || row[m.from] < m.units) {
      return invalid(`${m.warehouseId} is short of ${m.skuId}.`);
    }
    row[m.from] -= m.units;
    row[m.to] += m.units;
  }

  for (const n of plan.changes.newShipments) {
    const id = nextShipmentId(s);
    s.shipments.push({ id, ...n, status: "planned" });
    changed.push(id);
  }

  const violations = validateNetwork(s);
  if (violations.length) {
    return {
      ok: false,
      rejections: violations.map((v) => ({
        code: "invalid" as const,
        message: v.message,
      })),
    };
  }
  const total = (x: NetworkSnapshot) =>
    summarizeInventory(x)
      .map((i) => `${i.skuId}:${i.total}`)
      .join();
  if (total(s) !== total(input)) {
    return invalid("The plan would create or lose cartons.");
  }
  return { ok: true, snapshot: s, shipmentIds: changed };
}

const stateOf = (
  s: NetworkSnapshot,
  warehouseId: string,
  skuId: string,
): { available: number; reserved: number; stored: number } => {
  const r = s.stock.find(
    (x) => x.warehouseId === warehouseId && x.skuId === skuId,
  );
  return {
    available: r?.available ?? 0,
    reserved: r?.reserved ?? 0,
    stored: r?.stored ?? 0,
  };
};

const unitsIn = (s: NetworkSnapshot) =>
  summarizeInventory(s).reduce((n, i) => n + i.total, 0);

/**
 * What approving a plan would do, without changing anything: the stock at
 * every warehouse now, and at the end of the day with and without the plan,
 * and when each changed or new shipment delivers. Worked out on copies.
 */
export function previewPlan(
  input: NetworkSnapshot,
  option: RecoveryOption,
  minute: number,
  ops?: WarehouseOps,
): { ok: true; preview: PlanPreview } | { ok: false; rejections: Rejection[] } {
  const applied = applyPlan(input, option, ops);
  if (!applied.ok) return applied;
  const without = advanceTo(input, HORIZON_MINUTE).snapshot;
  const withPlan = advanceTo(applied.snapshot, HORIZON_MINUTE).snapshot;

  const rows = new Map<string, { warehouseId: string; skuId: string }>();
  for (const r of [...input.stock, ...withPlan.stock, ...without.stock]) {
    rows.set(`${r.warehouseId}/${r.skuId}`, r);
  }
  const customers = new Set(
    input.locations.filter((l) => l.kind === "customer").map((l) => l.id),
  );
  const hubs = new Set(
    input.locations.filter((l) => l.kind === "hub").map((l) => l.id),
  );
  const deliveries = withPlan.shipments
    .filter(
      (x) =>
        applied.shipmentIds.includes(x.id) && x.deliveredMinute !== undefined,
    )
    .map((x) => ({
      shipmentId: x.id,
      ...(x.orderId !== undefined ? { orderId: x.orderId } : {}),
      destinationId: x.destinationId,
      units: x.quantity,
      minute: x.deliveredMinute!,
      receiveAs: customers.has(x.destinationId)
        ? ("customer" as const)
        : hubs.has(x.destinationId)
          ? ("handed-over" as const)
          : (x.receiveAs ?? "available"),
    }))
    .sort(
      (a, b) => a.minute - b.minute || a.shipmentId.localeCompare(b.shipmentId),
    );

  return {
    ok: true,
    preview: {
      optionId: option.id,
      minute,
      untilMinute: HORIZON_MINUTE,
      stock: [...rows.values()]
        .sort(
          (a, b) =>
            a.warehouseId.localeCompare(b.warehouseId) ||
            a.skuId.localeCompare(b.skuId),
        )
        .map(({ warehouseId, skuId }) => ({
          warehouseId,
          skuId,
          now: stateOf(input, warehouseId, skuId),
          without: stateOf(without, warehouseId, skuId),
          with: stateOf(withPlan, warehouseId, skuId),
        })),
      deliveries,
      totalUnits: { before: unitsIn(input), after: unitsIn(withPlan) },
    },
  };
}

/**
 * What a plan changes, without its times: the trucks, roads, places, units
 * and stock moves. Two options with the same signature make the same
 * physical changes, even if worked out at different minutes.
 */
export function planSignature(o: Pick<RecoveryOption, "strategy" | "changes">) {
  return JSON.stringify({
    strategy: o.strategy,
    reroutes: o.changes.reroutes.map((r) => ({
      shipmentId: r.shipmentId,
      vehicleId: r.vehicleId,
      fromNodeId: r.fromNodeId,
      route: r.route,
      destinationId: r.destinationId ?? null,
      receiveAs: r.receiveAs ?? null,
      handover: r.handover
        ? {
            hubId: r.handover.hubId,
            edgeIndex: r.handover.edgeIndex,
            fromShipmentId: r.handover.fromShipmentId,
          }
        : null,
    })),
    newShipments: o.changes.newShipments.map((n) => ({
      orderId: n.orderId,
      skuId: n.skuId,
      quantity: n.quantity,
      originId: n.originId,
      destinationId: n.destinationId,
      vehicleId: n.vehicleId,
      route: n.route,
      handoff: n.handoff ?? null,
      collect: n.collect
        ? { shipmentId: n.collect.shipmentId, edgeIndex: n.collect.edgeIndex }
        : null,
      receiveAs: n.receiveAs ?? null,
    })),
    stockMoves: o.changes.stockMoves,
  });
}

export type RecheckResult =
  { ok: true; option: RecoveryOption } | { ok: false; rejections: Rejection[] };

/**
 * Checks a proposed plan again at the moment of approval: the plans for its
 * order are worked out afresh from the snapshot at `minute`, and the plan
 * must still be among them, make the same physical changes and be possible.
 * Its times, arrivals and costs are taken from the fresh copy, so a plan is
 * always applied as it stands now, never as it stood when proposed. Pure.
 */
export function recheckPlan(
  s: NetworkSnapshot,
  minute: number,
  ctx: RecoveryContext,
  proposed: RecoveryOption,
): RecheckResult {
  const orderId = proposed.orderIds[0]!;
  const comparison = orderRecovery(s, orderId, minute, ctx);
  const fresh = comparison?.options.find((o) => o.id === proposed.id);
  if (!comparison || !fresh) {
    const order = s.orders.find((o) => o.id === orderId);
    const done = s.shipments
      .filter((x) => x.orderId === orderId)
      .every((x) => x.status === "delivered");
    return {
      ok: false,
      rejections: [
        {
          code: "invalid",
          message:
            order && done
              ? "The order has been delivered since these plans were worked out; there is nothing left to change."
              : "This plan can no longer start where it was worked out: the trucks have moved on or the run has changed. Choose from the fresh plans.",
        },
      ],
    };
  }
  if (!fresh.feasible) return { ok: false, rejections: fresh.rejections };
  if (planSignature(fresh) !== planSignature(proposed)) {
    return {
      ok: false,
      rejections: [
        {
          code: "invalid",
          message:
            "This plan would now make different changes from the ones you reviewed (the trucks have moved on). Choose from the fresh plans.",
        },
      ],
    };
  }
  return { ok: true, option: fresh };
}

/** Every stock row whose figures differ between two snapshots, before and after. */
export function stockDiff(before: NetworkSnapshot, after: NetworkSnapshot) {
  const keys = new Map<string, { warehouseId: string; skuId: string }>();
  for (const r of [...before.stock, ...after.stock]) {
    keys.set(`${r.warehouseId}/${r.skuId}`, r);
  }
  return [...keys.values()]
    .map(({ warehouseId, skuId }) => ({
      warehouseId,
      skuId,
      before: stateOf(before, warehouseId, skuId),
      after: stateOf(after, warehouseId, skuId),
    }))
    .filter((r) => JSON.stringify(r.before) !== JSON.stringify(r.after))
    .sort(
      (a, b) =>
        a.warehouseId.localeCompare(b.warehouseId) ||
        a.skuId.localeCompare(b.skuId),
    );
}
