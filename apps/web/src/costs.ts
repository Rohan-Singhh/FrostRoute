import {
  type ApprovalReceipt,
  BreakdownOpsSchema,
  RateCardSchema,
  RoadStretchesSchema,
  WarehouseOpsSchema,
  type CostLine,
  type NetworkSnapshot,
  type Rate,
  type RateBasis,
  type RateCard,
  type RateSource,
  type RateUnit,
  type RecoveryOption,
} from "../../../packages/contracts/src/index";
import {
  penalty,
  recoveryFor,
  type RecoveryContext,
} from "../../../packages/engine/src/index";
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

/** Paise to the nearest whole rupee, halves away from zero. */
export function toRupees(paise: number): number {
  return Math.sign(paise) * Math.round(Math.abs(paise) / 100);
}

/**
 * "₹22,540", "−₹683": whole rupees for headline figures, where paise would
 * only be noise. The breakdown keeps paise ({@link money}).
 */
export function wholeRupees(paise: number): string {
  const r = toRupees(paise);
  return `${r < 0 ? "−" : ""}₹${Math.abs(r).toLocaleString("en-IN")}`;
}

/**
 * A plan's extra cost in words, in whole rupees: "extra cost ₹22,540", or
 * "₹679 less than the original plan" when the plan spends less than the
 * trips it replaces (a negative figure never reads as a cost).
 */
export function extraCostWords(paise: number): string {
  if (toRupees(paise) === 0) return "no extra cost";
  return paise > 0
    ? `extra cost ${wholeRupees(paise)}`
    : `${wholeRupees(-paise)} less than the original plan`;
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
  unit: ["carton", "cartons"],
  "unit-day": ["carton per day", "carton-days"],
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
      return q === 1 ? "1 carton" : `${q} cartons`;
    case "unit-day":
      return q === 1 ? "1 carton-day" : `${q} carton-days`;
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
  derived: "Derived estimate",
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

/** One input behind a rate, and whether it is published or assumed. */
export interface RateInput {
  text: string;
  basis: RateBasis;
  /** The first source behind this input, if any. */
  source: RateSource | null;
  /** How many more sources back it. */
  more: number;
  /** For a derived estimate: how it was worked out. */
  derivation?: string;
}

/**
 * Rates quoted as a published price over an assumed divisor: diesel per
 * litre over km per litre, a monthly wage over hours worked a month. The
 * divisor is our assumption even when the price is published, so it is
 * shown as its own input.
 */
const SPLIT_INPUTS: Record<
  string,
  {
    unit: RateUnit;
    price: (paise: number) => string;
    per: (n: number) => string;
    /** Sources that back the divisor rather than the price. */
    perSource?: RegExp;
  }
> = {
  distance: {
    unit: "km",
    price: (p) => `Diesel at ${money(p)} a litre`,
    per: (n) => `The truck runs ${n} km on a litre`,
    perSource: /mileage/i,
  },
  driving: {
    unit: "hour",
    price: (p) => `Driver pay of ${money(p)} a month`,
    per: (n) => `${n} working hours a month`,
  },
  waiting: {
    unit: "hour",
    price: (p) => `Driver pay of ${money(p)} a month`,
    per: (n) => `${n} working hours a month`,
  },
};

/**
 * The inputs behind one rate, each marked published or assumed, so a
 * sourced price does not make an assumed efficiency look measured.
 */
export function rateInputs(key: string, rate: Rate): RateInput[] {
  const input = (
    text: string,
    basis: RateBasis,
    sources: RateSource[],
  ): RateInput => ({
    text,
    basis,
    source: sources[0] ?? null,
    more: Math.max(0, sources.length - 1),
  });
  const split = SPLIT_INPUTS[key];
  if (
    split &&
    rate.per > 1 &&
    rate.unit === split.unit &&
    rate.paise !== null
  ) {
    const forPer = (s: RateSource) => !!split.perSource?.test(s.title);
    return [
      input(
        split.price(rate.paise),
        rate.basis,
        rate.sources.filter((s) => !forPer(s)),
      ),
      input(split.per(rate.per), "assumption", rate.sources.filter(forPer)),
    ];
  }
  const only = input(
    rateValue(rate.paise, rate.per, rate.unit),
    rate.basis,
    rate.sources,
  );
  return [rate.derivation ? { ...only, derivation: rate.derivation } : only];
}

const minutesLate = (o: RecoveryOption, orderId: string) =>
  o.arrivals.find((a) => a.orderId === orderId)?.minutesLate ?? 0;

/**
 * The late-penalty lines a plan carries for one order, in paise. These are
 * against the trip as dispatched, so they can be negative (avoided).
 */
export function latePenaltyLines(o: RecoveryOption, orderId: string): number {
  return o.costs
    .filter((l) => l.rateKey === `late-penalty:${orderId}`)
    .reduce((sum, l) => sum + (l.amountPaise ?? 0), 0);
}

/** The whole late penalty for so many minutes late, in paise. */
export type PenaltyFor = (minutesLate: number) => number;

/**
 * "vs waiting: ₹21,857 more, avoids 1 h 3 min late (₹525 penalty)": a plan
 * against the waiting plan, the do-nothing baseline. The difference is taken
 * between the whole-rupee totals the cards show, so the figures on screen
 * add up. Null for the waiting plan itself, or when waiting is not possible.
 */
export function versusWaiting(
  o: RecoveryOption,
  wait: RecoveryOption | null | undefined,
  orderId: string,
  penaltyFor: PenaltyFor,
): string | null {
  if (!wait || o.id === wait.id) return null;
  const diff = toRupees(o.totalPaise) - toRupees(wait.totalPaise);
  const known = o.partial || wait.partial ? " in known costs" : "";
  const cost =
    diff === 0
      ? `the same cost${known}`
      : `${wholeRupees(Math.abs(diff) * 100)} ${diff > 0 ? "more" : "less"}${known}`;
  const mine = minutesLate(o, orderId);
  const theirs = minutesLate(wait, orderId);
  const avoided = penaltyFor(theirs) - penaltyFor(mine);
  const time =
    theirs > mine
      ? mine === 0
        ? `avoids ${duration(theirs)} late${avoided > 0 ? ` (${wholeRupees(avoided)} penalty)` : ""}`
        : `${duration(theirs - mine)} less late${avoided > 0 ? ` (${wholeRupees(avoided)} less penalty)` : ""}`
      : theirs < mine
        ? `${duration(mine - theirs)} later`
        : "arrives no sooner";
  return `vs waiting: ${cost}, ${time}`;
}

/**
 * What the waiting plan really costs, so ₹0 of new spending never reads as
 * free: "No extra spend; its cost is the late penalty: ₹525".
 */
export function waitingNote(
  wait: RecoveryOption,
  orderId: string,
  penaltyFor: PenaltyFor,
): string | null {
  const due = penaltyFor(minutesLate(wait, orderId));
  if (due <= 0) return wait.totalPaise === 0 ? "No extra spend" : null;
  const spend = toRupees(wait.totalPaise - latePenaltyLines(wait, orderId));
  return spend <= 0
    ? `No extra spend; its cost is the late penalty: ${wholeRupees(due)}`
    : `${wholeRupees(spend * 100)} of new spending, plus the late penalty: ${wholeRupees(due)}`;
}

/**
 * What doing nothing costs each order now at risk and not yet recovered: the
 * waiting plan's whole cost (driver time and the late penalty), worked out
 * by the same engine as the plans, at the minute the dispatcher continues.
 */
export function delayCostsAt(
  s: NetworkSnapshot,
  minute: number,
  recovered: ReadonlySet<string>,
  ctx: RecoveryContext = RECOVERY_CONTEXT,
): { orderId: string; totalPaise: number; penaltyPaise: number }[] {
  return recoveryFor(s, minute, ctx)
    .filter((c) => !recovered.has(c.orderId))
    .flatMap((c) => {
      const wait = c.options.find((o) => o.strategy === "wait");
      return wait
        ? [
            {
              orderId: c.orderId,
              totalPaise: wait.totalPaise,
              penaltyPaise: latePenaltyLines(wait, c.orderId),
            },
          ]
        : [];
    });
}

/** The late penalty alone, for an order late by so many minutes. */
export function orderPenalty(
  s: NetworkSnapshot,
  orderId: string,
  minutesLate: number,
): number {
  const perHour =
    s.orders.find((o) => o.id === orderId)?.latePenaltyPaisePerHour ?? 0;
  return penalty(RECOVERY_CONTEXT.rates, perHour, minutesLate);
}

/**
 * A late order with no recovery plan: "no recovery plan · the delay cost
 * ₹683 (₹525 late penalty, ₹158 driver time)", or the penalty alone.
 */
export function delayWords(d: {
  totalPaise: number;
  penaltyPaise: number;
}): string {
  const rest = d.totalPaise - d.penaltyPaise;
  return toRupees(rest) > 0
    ? `no recovery plan · the delay cost ${wholeRupees(d.totalPaise)} (${wholeRupees(d.penaltyPaise)} late penalty, ${wholeRupees(rest)} driver time)`
    : `no recovery plan · late penalty ${wholeRupees(d.penaltyPaise)}`;
}

/**
 * The day's cost in one line, recovery spending and the cost of delays kept
 * apart, so doing nothing never reads as free.
 */
export function dayCostWords(
  recoveryPaise: number,
  delayPaise: number,
): string {
  const delay = toRupees(delayPaise) > 0;
  const recovery = toRupees(recoveryPaise) !== 0;
  if (!delay && !recovery) return "No extra cost.";
  if (!recovery) {
    return `No recovery plan approved. The delay cost ${wholeRupees(delayPaise)}.`;
  }
  const plans =
    recoveryPaise > 0
      ? `Approved plans: ${wholeRupees(recoveryPaise)} extra`
      : `Recovery plans: ${wholeRupees(-recoveryPaise)} less than the original plan`;
  return delay
    ? `${plans}. Delays without a plan: ${wholeRupees(delayPaise)}.`
    : `${plans}.`;
}

/** Minutes to "HH:MM" on the run's clock. */
export type ClockText = (minute: number) => string;

/** "17:33, 1 h 3 min late" or "14:08, on time": an arrival and its lateness. */
export function arrivalWords(
  eta: number,
  minutesLate: number,
  hhmm: ClockText,
): string {
  return `${hhmm(eta)}, ${minutesLate > 0 ? `${duration(minutesLate)} late` : "on time"}`;
}

/**
 * The deadline result of an order as the day ended: "met 16:30",
 * "1 h 6 min late, missed 16:30", or "not delivered today".
 */
export function deadlineWords(
  o: { delivered: boolean; minutesLate: number; deadlineMinute: number },
  hhmm: ClockText,
): string {
  if (!o.delivered) return "not delivered today";
  return o.minutesLate > 0
    ? `${duration(o.minutesLate)} late, missed ${hhmm(o.deadlineMinute)}`
    : `met ${hhmm(o.deadlineMinute)}`;
}

/** Another order whose arrival an approved plan changed. */
export interface OtherDelivery {
  orderId: string;
  /** Its arrival without the plan. */
  before: number;
  /** Its arrival with the plan. */
  after: number;
  /** Minutes past its deadline with the plan. */
  minutesLate: number;
}

/**
 * The orders that approved plans changed without recovering them (a passing
 * truck's own load, say): from each receipt's arrivals as checked at
 * approval, the arrival without the plans against the arrival with them.
 * Orders whose arrival did not move in the end are left out.
 */
export function otherDeliveries(
  receipts: readonly Pick<ApprovalReceipt, "orderIds" | "arrivals">[],
): OtherDelivery[] {
  const out = new Map<string, OtherDelivery>();
  for (const r of receipts) {
    for (const a of r.arrivals) {
      if (r.orderIds.includes(a.orderId) || a.eta === a.plannedEta) continue;
      const earlier = out.get(a.orderId);
      out.set(a.orderId, {
        orderId: a.orderId,
        before: earlier?.before ?? a.plannedEta,
        after: a.eta,
        minutesLate: a.minutesLate,
      });
    }
  }
  return [...out.values()].filter((c) => c.after !== c.before);
}

/**
 * "not affected", or which other orders changed and how:
 * "Agra cold store 25 min later (14:33, on time)".
 */
export function otherDeliveriesWords(
  changes: readonly OtherDelivery[],
  customer: (orderId: string) => string,
  hhmm: ClockText,
): string {
  if (!changes.length) return "not affected";
  return changes
    .map((c) => {
      const diff = c.after - c.before;
      return `${customer(c.orderId)} ${duration(diff)} ${diff > 0 ? "later" : "earlier"} (${arrivalWords(c.after, c.minutesLate, hhmm)})`;
    })
    .join("; ");
}
