import type {
  ApprovalReceipt,
  BaselineSaving,
  NetworkSnapshot,
  PlanPreview,
  PlanProposal,
  PlanStop,
  RecoveryOption,
  StockMove,
} from "../../../packages/contracts/src/index";
import { nodeName, unitsAtSite } from "../../../packages/engine/src/index";
import { duration, money } from "./costs";

/**
 * Plain-language text for a plan proposal: the stops a plan changes, the
 * stock it moves and what it saves against waiting. Every number comes from
 * the proposal the server worked out; nothing here knows the demo's figures.
 */

/** The first block of a UUID, enough to tell proposals apart on screen. */
export const shortId = (uuid: string) => uuid.split("-")[0] ?? uuid;

const truckName = (s: NetworkSnapshot, id: string) =>
  s.vehicles.find((v) => v.id === id)?.name ?? id;

/** "Truck 1 unloads its 100 cartons at Agra warehouse to be stored, instead of going on to Lucknow city hospital." */
export function stopText(s: NetworkSnapshot, stop: PlanStop): string {
  const truck = truckName(s, stop.vehicleId);
  const place = nodeName(s, stop.nodeId);
  const instead = stop.insteadOfId
    ? `, instead of going on to ${nodeName(s, stop.insteadOfId)}`
    : "";
  switch (stop.action) {
    case "new-route": {
      const via = (stop.via ?? []).map((id) => nodeName(s, id));
      return `${truck} takes a new route from ${place}${via.length ? ` via ${via.join(", ")}` : ""}.`;
    }
    case "store":
      return `${truck} unloads its ${stop.units} cartons at ${place} to be stored${instead}.`;
    case "hand-over":
      return `${truck} hands its ${stop.units} cartons over at ${place}${instead}.`;
    case "collect":
      return `${truck} stops at ${place} to collect ${stop.units} cartons.`;
    case "load":
      return `${truck} loads ${stop.units} cartons at ${place}.`;
    case "deliver":
      return `${truck} delivers ${stop.units} cartons to ${place}.`;
    case "stranded":
      return `${truck} stays at ${place} with its ${stop.units} cartons until they are moved across.`;
    case "set-off":
      return `${truck} sets off empty from ${place}.`;
    case "return":
      return `${truck} brings the ${stop.units} cartons back to ${place}, where they go back on the shelf.`;
  }
}

/**
 * The waiting plan in a few words, from what the engine found it would do
 * from this minute: "Wait for the road to open" only while the truck would
 * really stand at a closed road; "Wait for the repair" for a breakdown;
 * otherwise it drives on ("Drive on through the fog") or nothing changes.
 */
export function waitWords(title: string): string {
  if (/to be repaired/.test(title)) {
    return /road to reopen/.test(title)
      ? "Wait for the repair and the road to open"
      : "Wait for the repair";
  }
  if (/until the road reopens/.test(title)) return "Wait for the road to open";
  if (/through the fog/.test(title)) return "Drive on through the fog";
  if (/speed limit|lower speed/.test(title)) {
    return "Drive on at the speed limit";
  }
  return "Keep to the planned route";
}

/** "Agra warehouse: on the shelf 300 → 300, stored 0 → 100" for every warehouse a plan changes. */
export function stockChanges(s: NetworkSnapshot, p: PlanPreview): string[] {
  const states = ["available", "reserved", "stored"] as const;
  const word = {
    available: "on the shelf",
    reserved: "set aside for orders",
    stored: "stored",
  };
  return p.stock
    .map((r) => {
      const parts = states
        .filter((k) => r.with[k] !== r.without[k])
        .map((k) => `${word[k]} ${r.without[k]} → ${r.with[k]}`);
      return parts.length
        ? `${nodeName(s, r.warehouseId)}: ${parts.join(", ")}`
        : null;
    })
    .filter((t): t is string => t !== null);
}

/** "Saves ₹1,293 against waiting", or a known-costs comparison when some cost is unknown. */
export function savingText(saving: BaselineSaving | undefined): string | null {
  if (!saving) return null;
  const amount = money(Math.abs(saving.paise));
  if (saving.definitive) {
    if (saving.paise === 0) return "Costs the same as waiting";
    return saving.paise > 0
      ? `Saves ${amount} against waiting`
      : `Costs ${amount} more than waiting`;
  }
  // Some cost is unknown: compare known costs only, and say so.
  if (saving.paise === 0) {
    return "Known costs equal waiting's; some costs are unknown";
  }
  return saving.paise > 0
    ? `Known costs ${amount} below waiting's; some costs are unknown, so no saving is claimed`
    : `Known costs ${amount} above waiting's, before unknown costs`;
}

export type ProposalStatus = "current" | "run-changed" | "expired";

/** Whether a proposal still describes the run: same saved state, not expired. */
export function proposalStatus(
  p: PlanProposal,
  stateVersion: number,
  nowMs: number,
): ProposalStatus {
  if (p.stateVersion !== stateVersion) return "run-changed";
  if (nowMs >= Date.parse(p.expiresAt)) return "expired";
  return "current";
}

/** Rupees typed by the dispatcher as paise, or null when not a whole number in range. */
export function penaltyInput(text: string, maxPaise: number): number | null {
  if (!/^\d{1,7}$/.test(text.trim())) return null;
  const paise = Number(text.trim()) * 100;
  return paise <= maxPaise ? paise : null;
}

/** "Kanpur DC: on the shelf 150 → 50, set aside for orders 0 → 100" for one stock row an approval changed. */
export function receiptStockText(
  s: NetworkSnapshot,
  row: ApprovalReceipt["stock"][number],
): string {
  const word = {
    available: "on the shelf",
    reserved: "set aside for orders",
    stored: "stored",
  };
  const parts = (["available", "reserved", "stored"] as const)
    .filter((k) => row.before[k] !== row.after[k])
    .map((k) => `${word[k]} ${row.before[k]} → ${row.after[k]}`);
  return `${nodeName(s, row.warehouseId)}: ${parts.join(", ")}`;
}

/** "When Truck 1 reaches Agra warehouse, its 100 cartons are stored there." */
export function onArrivalText(
  s: NetworkSnapshot,
  receipt: ApprovalReceipt,
  move: StockMove,
): string {
  const carrier = s.shipments.find(
    (x) =>
      receipt.shipmentIds.includes(x.id) &&
      x.destinationId === move.warehouseId,
  );
  const who = carrier ? truckName(s, carrier.vehicleId) : "the truck";
  const state = move.to === "stored" ? "stored" : "put on the shelf";
  return `When ${who} reaches ${nodeName(s, move.warehouseId)}, its ${move.units} cartons are ${state} there.`;
}

/**
 * For the conflict demo: the warehouse and units a plan takes from free
 * stock (a substitution's or split's supplier), so a simulated competing
 * order can take them first. Null for plans that take no free stock.
 */
export function stockTaken(
  o: RecoveryOption,
): { warehouseId: string; skuId: string; units: number } | null {
  const move = o.changes.stockMoves.find((m) => m.from === "available");
  return move
    ? { warehouseId: move.warehouseId, skuId: move.skuId, units: move.units }
    : null;
}

/**
 * "Why this works": two to four facts that show a plan can really be done,
 * all read from the plan and the run it was worked out on: the free stock a
 * warehouse gives up, the trucks that do the work and that they are free,
 * room at the warehouse that takes a load in, and the other deliveries.
 * `hhmm` turns a simulation minute into a clock time.
 */
export function whyItWorks(
  s: NetworkSnapshot,
  orderId: string,
  o: RecoveryOption,
  hhmm: (minute: number) => string,
): string[] {
  const { reroutes, newShipments, stockMoves } = o.changes;
  const others = othersText(s, orderId, o);
  const own = s.shipments.find(
    (x) => x.orderId === orderId && x.status !== "delivered",
  );
  if (!newShipments.length && !stockMoves.length) {
    // Waiting or a detour: the truck keeps its own load.
    const x =
      s.shipments.find((sh) => sh.id === reroutes[0]?.shipmentId) ?? own;
    const eta = Math.max(...o.arrivals.map((a) => a.eta));
    const keeps = x
      ? `${truckName(s, x.vehicleId)} keeps its ${x.quantity} cartons${
          reroutes.length ? " and takes the new road itself" : ""
        }, arriving at ${hhmm(eta)}.`
      : null;
    return [
      "Nothing extra is used: no other truck and no stock from any warehouse.",
      keeps,
      others,
    ].filter((t): t is string => t !== null);
  }

  // Each warehouse that gives up free stock, with the truck that carries it.
  const supplies = stockMoves
    .filter((m) => m.from === "available")
    .map((m) => {
      const before =
        s.stock.find(
          (r) => r.warehouseId === m.warehouseId && r.skuId === m.skuId,
        )?.available ?? 0;
      const trip = newShipments.find(
        (x) => x.originId === m.warehouseId && !x.handoff && !x.collect,
      );
      return {
        stock: `${nodeName(s, m.warehouseId)} has ${before} cartons free on the shelf; this plan takes ${m.units}, leaving ${before - m.units}.`,
        truck: trip ? tripText(s, o, trip, hhmm) : null,
        trip,
      };
    });
  const used = new Set(supplies.map((x) => x.trip));
  const trucks = newShipments
    .filter((x) => !used.has(x))
    .map((x) => tripText(s, o, x, hhmm));

  // Loads a warehouse takes in: a diverted load, or one brought back.
  const intake = [
    ...reroutes
      .filter((r) => r.destinationId)
      .map((r) => ({
        warehouseId: r.destinationId!,
        units: s.shipments.find((x) => x.id === r.shipmentId)?.quantity ?? 0,
        verb: r.receiveAs === "stored" ? "storing" : "taking in",
      })),
    ...newShipments
      .filter((x) => !x.orderId)
      .map((x) => ({
        warehouseId: x.destinationId,
        units: x.quantity,
        verb: "taking back",
      })),
  ].filter(
    (r) =>
      r.units > 0 && s.warehouses.some((w) => w.locationId === r.warehouseId),
  );
  const rooms = intake.map((r) => {
    const cap = s.warehouses.find(
      (w) => w.locationId === r.warehouseId,
    )!.capacityUnits;
    const now = unitsAtSite(s, r.warehouseId);
    const after = now + r.units;
    const place = nodeName(s, r.warehouseId);
    return after <= cap
      ? `${place} has room: ${now} of its ${cap} spaces in use, ${after} after ${r.verb} the ${r.units} cartons.`
      : `${place}: ${now} of its ${cap} spaces in use; ${r.verb} the ${r.units} cartons would make ${after}.`;
  });

  const rest = [...trucks, ...rooms, others];
  const split = supplies.flatMap((x) =>
    [x.stock, x.truck].filter((t): t is string => t !== null),
  );
  // Keep it to four lines: past that, each warehouse's stock and truck share one.
  const lines =
    split.length + rest.length > 4
      ? [
          ...supplies.map((x) =>
            [x.stock, x.truck].filter((t) => t !== null).join(" "),
          ),
          ...rest,
        ]
      : [...split, ...rest];
  return lines;
}

/** "Truck 2 is free at Kanpur DC (no other trip booked) and sets off at 06:00." */
function tripText(
  s: NetworkSnapshot,
  o: RecoveryOption,
  x: RecoveryOption["changes"]["newShipments"][number],
  hhmm: (minute: number) => string,
): string {
  const truck = truckName(s, x.vehicleId);
  if (x.handoff && o.pickup) {
    const p = o.pickup;
    return `${truck} already passes ${nodeName(s, p.hubId)} on its way to ${nodeName(s, p.carrier.destinationId)}, with room for the ${p.cargo.units} cartons.`;
  }
  const v = s.vehicles.find((y) => y.id === x.vehicleId);
  const free =
    v?.status === "idle" &&
    v.locationId === x.originId &&
    !s.shipments.some((y) => y.vehicleId === v.id && y.status !== "delivered");
  const where = nodeName(s, x.originId);
  const start = free
    ? `${truck} is free at ${where} (no other trip booked)`
    : `${truck} leaves ${where}`;
  if (x.collect && o.rescue) {
    return `${start} and reaches ${truckName(s, o.rescue.broken.vehicleId)} at ${hhmm(o.rescue.relief.arriveSiteMinute)}.`;
  }
  return free
    ? `${start} and sets off at ${hhmm(x.departMinute)}.`
    : `${start} at ${hhmm(x.departMinute)}.`;
}

/** "Jaipur store's delivery is not affected.", or which deliveries a plan makes later. */
function othersText(
  s: NetworkSnapshot,
  orderId: string,
  o: RecoveryOption,
): string {
  const customer = (id: string) => {
    const order = s.orders.find((x) => x.id === id);
    return order ? nodeName(s, order.customerId) : id;
  };
  const open = s.orders.filter(
    (x) =>
      x.id !== orderId &&
      !s.shipments.some((y) => y.orderId === x.id && y.status === "delivered"),
  );
  const later = new Map<string, number>();
  for (const a of o.arrivals) {
    if (a.orderId !== orderId && a.eta > a.plannedEta) {
      later.set(a.orderId, a.eta - a.plannedEta);
    }
  }
  for (const a of o.approvals) {
    if (a.orderId !== orderId && !later.has(a.orderId)) {
      later.set(a.orderId, a.addedMinutes);
    }
  }
  const hit = [...later].map(
    ([id, minutes]) =>
      `${customer(id)}'s delivery arrives ${duration(minutes)} later.`,
  );
  const fine = open.filter((x) => !later.has(x.id)).map((x) => customer(x.id));
  const untouched =
    fine.length === 0
      ? null
      : fine.length === 1
        ? `${fine[0]}'s delivery is not affected.`
        : `Other deliveries (${fine.join(", ")}) are not affected.`;
  if (!hit.length) return untouched ?? "No other delivery is affected.";
  return [...hit, untouched].filter((t) => t !== null).join(" ");
}
