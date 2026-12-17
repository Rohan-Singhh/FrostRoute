import {
  BreakdownOpsSchema,
  RateCardSchema,
  RoadStretchesSchema,
  WarehouseOpsSchema,
  type CostLine,
  type Rate,
  type RateBasis,
  type RateCard,
  type RateUnit,
} from "../../../packages/contracts/src/index";
import type { RecoveryContext } from "../../../packages/engine/src/index";
import rates from "../../../data/rates.json";
import stretches from "../../../data/road-stretches.json";
import warehouseOps from "../../../data/scenarios/warehouse.json";
import breakdownOps from "../../../data/scenarios/breakdown.json";

/**
 * The corridor's rate card, road stretches and warehouse operations, checked
 * once when the page loads, and the plain-language text for costs and rates.
 */
export const RECOVERY_CONTEXT: RecoveryContext = {
  rates: RateCardSchema.parse(rates),
  stretches: RoadStretchesSchema.parse(stretches),
  ops: WarehouseOpsSchema.parse(warehouseOps),
  breakdowns: BreakdownOpsSchema.parse(breakdownOps),
};

/** "₹3,100", "₹916.67", "−₹1,329.29": whole rupees, or paise to two places. */
export function money(paise: number): string {
  const abs = Math.abs(paise);
  const digits = abs % 100 === 0 ? 0 : 2;
  const text = (abs / 100).toLocaleString("en-IN", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
  return `${paise < 0 ? "−" : ""}₹${text}`;
}

/** "2 h 44 min", "45 min", "6 h". */
export function duration(minutes: number): string {
  const m = Math.abs(Math.round(minutes));
  const h = Math.floor(m / 60);
  const rest = m % 60;
  if (!h) return `${rest} min`;
  return rest ? `${h} h ${rest} min` : `${h} h`;
}

/** "120 km", "69.1 km". */
export function km(metres: number): string {
  const value = Math.abs(metres) / 1000;
  return `${value.toLocaleString("en-IN", { maximumFractionDigits: 1 })} km`;
}

const UNIT_WORD: Record<RateUnit, [string, string]> = {
  km: ["km", "km"],
  hour: ["hour", "hours"],
  unit: ["unit", "units"],
  "unit-day": ["unit per day", "unit-days"],
  trip: ["trip", "trips"],
};

/** "₹8.45 per km", "about ₹7.12 per km (₹2,150 per 302 km)", "unknown". */
export function rateValue(paise: number | null, per: number, unit: RateUnit) {
  if (paise === null) return "unknown";
  const [one, many] = UNIT_WORD[unit];
  if (per === 1) return `${money(paise)} per ${one}`;
  return `about ${money(Math.round(paise / per))} per ${one} (${money(paise)} per ${per} ${many})`;
}

const QUANTITY_RATE_UNIT: Record<CostLine["unit"], RateUnit> = {
  m: "km",
  min: "hour",
  unit: "unit",
  "unit-day": "unit-day",
  trip: "trip",
};

function quantity(line: CostLine): string {
  const q = Math.abs(line.quantity);
  switch (line.unit) {
    case "m":
      return km(q);
    case "min":
      return duration(q);
    case "unit":
      return `${q} units`;
    case "unit-day":
      return `${q} unit-days`;
    case "trip":
      return q === 1 ? "1 trip" : `${q} trips`;
  }
}

/** "120 km at ₹12 per km", or "" for a flat amount. */
export function lineDetail(line: CostLine): string {
  if (line.quantity === 0) return "";
  const rate =
    line.ratePaise === null
      ? "an unknown rate"
      : line.kind === "late-penalty"
        ? `${money(line.ratePaise ?? 0)} per hour late`
        : rateValue(
            line.ratePaise,
            line.ratePer,
            QUANTITY_RATE_UNIT[line.unit],
          );
  return `${quantity(line)} at ${rate}`;
}

/** "Extra distance, Truck 1: 120 km at ₹12 per km = ₹1,440". */
export function lineText(line: CostLine): string {
  const amount =
    line.amountPaise === null ? "unknown" : money(line.amountPaise);
  const detail = lineDetail(line);
  return detail
    ? `${line.label}: ${detail} = ${amount}`
    : `${line.label}: ${amount}`;
}

export const BASIS_LABEL: Record<RateBasis, string> = {
  sourced: "Published figure",
  assumption: "Assumption",
  contract: "Invented contract term",
  unknown: "Unknown",
  test: "Test figure",
};

/** Every rate on the card, in the order the note lists them. */
export function cardRates(card: RateCard): { key: string; rate: Rate }[] {
  return [
    { key: "distance", rate: card.distance },
    ...(card.driving ? [{ key: "driving", rate: card.driving }] : []),
    { key: "waiting", rate: card.waiting },
    ...(card.tolls ?? []).map((t) => ({ key: `toll:${t.id}`, rate: t.rate })),
    { key: "handling", rate: card.handling },
    { key: "storage", rate: card.storage },
    { key: "dispatch", rate: card.dispatch },
    { key: "vehicle", rate: card.vehicle },
    { key: "replenishment", rate: card.replenishment },
  ];
}

/** "No free allowance; no cap." from a rate's terms. */
export function rateTerms(rate: Rate): string {
  const free =
    rate.free === 0
      ? "No free allowance"
      : `First ${rate.unit === "km" ? km(rate.free) : rate.unit === "hour" ? duration(rate.free) : rate.free} free`;
  const cap =
    rate.capPaise === null ? "no cap" : `capped at ${money(rate.capPaise)}`;
  return `${free}; ${cap}.`;
}
