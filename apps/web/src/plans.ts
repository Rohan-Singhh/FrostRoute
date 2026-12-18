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
import { nodeName } from "../../../packages/engine/src/index";
import { money } from "./costs";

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
