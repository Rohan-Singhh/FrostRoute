import type {
  CostLine,
  NetworkSnapshot,
  Rate,
  RateCard,
  RateUnit,
  RecoveryComparison,
  RecoveryOption,
  RoadStretches,
  Strategy,
} from "../../../contracts/src/index";

/**
 * Prices a recovery plan as the extra cost over the original trip. Pure and
 * deterministic: integer paise, metres and minutes in, integer paise out.
 *
 * - Every plan is measured against the same thing: the rest of the original
 *   trip, from the place the plan starts, with no disruption. Costs already
 *   incurred (distance driven, time spent) are sunk and never counted.
 * - A negative quantity is a cost the plan avoids, and its amount is negative.
 * - Fuel has no rate of its own: the distance rate covers it, so it is charged
 *   exactly once. When the distance rate also covers the driver, extra driving
 *   time is not charged again.
 * - A cost whose rate is unknown has a null amount, and the plan is partial.
 */

/** Quantities are counted in metres for km rates and minutes for hourly ones. */
const BASE: Record<RateUnit, number> = {
  km: 1000,
  hour: 60,
  unit: 1,
  "unit-day": 1,
  trip: 1,
};
const QUANTITY_UNIT: Record<RateUnit, CostLine["unit"]> = {
  km: "m",
  hour: "min",
  unit: "unit",
  "unit-day": "unit-day",
  trip: "trip",
};

/** n / d for integers, rounded half away from zero. */
export function divRound(n: number, d: number): number {
  const a = Math.abs(n);
  const q = Math.floor((2 * a + d) / (2 * d));
  return n < 0 ? -q || 0 : q;
}

/**
 * The charge for a quantity at a rate, or null when the rate is unknown.
 * The free allowance and the cap apply to extra quantities, not avoided ones.
 */
export function charge(rate: Rate, quantity: number): number | null {
  if (quantity === 0) return 0;
  if (rate.paise === null) return null;
  const q = quantity > 0 ? Math.max(0, quantity - rate.free) : quantity;
  const amount = divRound(q * rate.paise, rate.per * BASE[rate.unit]);
  return rate.capPaise !== null && amount > rate.capPaise
    ? rate.capPaise
    : amount;
}

/** A late penalty for minutes past the deadline, under the card's grace and cap. */
export function penalty(
  card: RateCard,
  paisePerHour: number,
  minutesLate: number,
): number {
  const chargeable = Math.max(0, minutesLate - card.latePenalty.graceMinutes);
  const amount = divRound(chargeable * paisePerHour, 60);
  const cap = card.latePenalty.capPaise;
  return cap !== null && amount > cap ? cap : amount;
}

/** What a plan changes, as quantities against the rest of the original trip. */
export interface PlanQuantities {
  /** Extra metres driven by each vehicle (negative: fewer). */
  distance: { vehicleId: string; metres: number }[];
  /** Extra time spent driving, beyond waiting (negative: less). */
  drivingMinutes: number;
  /** Time spent holding for closures. */
  waitingMinutes: number;
  /** Change in metres on each toll class, or null when a road's stretches are unknown. */
  toll: { classId: string; metres: number }[] | null;
  /** Units unloaded and received at a warehouse they were not meant for. */
  handledUnits: number;
  storedUnitDays: number;
  /** Units picked and loaded for a replacement dispatch. */
  dispatchedUnits: number;
  /** Extra vehicle trips. */
  vehicleTrips: number;
  replenishedUnits: number;
  /** Each affected order's lateness under the plan and on the original trip. */
  late: { orderId: string; minutesLate: number; plannedMinutesLate: number }[];
}

export const NO_CHANGE: PlanQuantities = {
  distance: [],
  drivingMinutes: 0,
  waitingMinutes: 0,
  toll: [],
  handledUnits: 0,
  storedUnitDays: 0,
  dispatchedUnits: 0,
  vehicleTrips: 0,
  replenishedUnits: 0,
  late: [],
};

function line(
  kind: CostLine["kind"],
  label: string,
  rateKey: string,
  rate: Rate,
  quantity: number,
): CostLine {
  return {
    kind,
    label,
    rateKey,
    quantity,
    unit: QUANTITY_UNIT[rate.unit],
    ratePaise: rate.paise,
    ratePer: rate.per,
    amountPaise: charge(rate, quantity),
  };
}

/** Itemised extra costs. Lines with nothing to charge are left out. */
export function priceQuantities(
  s: NetworkSnapshot,
  card: RateCard,
  q: PlanQuantities,
): CostLine[] {
  const out: CostLine[] = [];
  const vehicleName = (id: string) =>
    s.vehicles.find((v) => v.id === id)?.name ?? id;

  for (const d of q.distance) {
    if (d.metres === 0) continue;
    out.push(
      line(
        "distance",
        `${d.metres > 0 ? "Extra" : "Less"} distance, ${vehicleName(d.vehicleId)}`,
        "distance",
        card.distance,
        d.metres,
      ),
    );
  }
  // With the driver in the distance rate, extra driving time costs nothing more.
  if (card.driving && q.drivingMinutes !== 0) {
    out.push(
      line(
        "driving",
        q.drivingMinutes > 0 ? "Extra driving time" : "Less driving time",
        "driving",
        card.driving,
        q.drivingMinutes,
      ),
    );
  }
  if (q.waitingMinutes !== 0) {
    out.push(
      line("waiting", "Waiting", "waiting", card.waiting, q.waitingMinutes),
    );
  }

  if (card.tolls) {
    if (q.toll === null) {
      out.push({
        kind: "toll",
        label: "Tolls (a road on this route has no stretch data)",
        rateKey: "toll",
        quantity: 0,
        unit: "m",
        ratePaise: null,
        ratePer: 1,
        amountPaise: null,
      });
    } else {
      for (const t of q.toll) {
        const cls = card.tolls.find((c) => c.id === t.classId);
        // Toll-free classes are listed with the rates, not as zero lines.
        if (!cls || t.metres === 0 || cls.rate.paise === 0) continue;
        out.push(
          line(
            "toll",
            t.metres > 0 ? cls.rate.label : `${cls.rate.label} avoided`,
            `toll:${cls.id}`,
            cls.rate,
            t.metres,
          ),
        );
      }
    }
  }

  const flat: [CostLine["kind"], number, Rate][] = [
    ["handling", q.handledUnits, card.handling],
    ["storage", q.storedUnitDays, card.storage],
    ["dispatch", q.dispatchedUnits, card.dispatch],
    ["vehicle", q.vehicleTrips, card.vehicle],
    ["replenishment", q.replenishedUnits, card.replenishment],
  ];
  for (const [kind, quantity, rate] of flat) {
    if (quantity !== 0) out.push(line(kind, rate.label, kind, rate, quantity));
  }

  for (const l of q.late) {
    const order = s.orders.find((o) => o.id === l.orderId);
    if (!order || l.minutesLate === l.plannedMinutesLate) continue;
    const rate = order.latePenaltyPaisePerHour;
    const customer =
      s.locations.find((c) => c.id === order.customerId)?.name ?? order.id;
    out.push({
      kind: "late-penalty",
      label:
        l.minutesLate > l.plannedMinutesLate
          ? `Late delivery penalty, ${customer}`
          : `Late delivery penalty avoided, ${customer}`,
      rateKey: `late-penalty:${order.id}`,
      quantity: l.minutesLate - l.plannedMinutesLate,
      unit: "min",
      ratePaise: rate,
      ratePer: 1,
      amountPaise:
        penalty(card, rate, l.minutesLate) -
        penalty(card, rate, l.plannedMinutesLate),
    });
  }
  return out;
}

/** Sum of the known amounts, and whether any amount is unknown. */
export function totalOf(lines: CostLine[]): {
  totalPaise: number;
  partial: boolean;
} {
  let totalPaise = 0;
  let partial = false;
  for (const l of lines) {
    if (l.amountPaise === null) partial = true;
    else totalPaise += l.amountPaise;
  }
  return { totalPaise, partial };
}

// ---- Tolls by named stretch ----------------------------------------------

const patterns = new Map<string, RegExp>();
const pattern = (source: string) => {
  let re = patterns.get(source);
  if (!re) patterns.set(source, (re = new RegExp(source)));
  return re;
};

/**
 * Metres on each toll class along a route: each named stretch of each road
 * goes to the first class whose pattern matches "<ref> | <name>". Null when a
 * road has no stretch data or a stretch matches no class: the toll is then
 * unknown, never guessed.
 */
export function tollMetres(
  card: RateCard,
  stretches: RoadStretches | undefined,
  route: readonly string[],
): Map<string, number> | null {
  const out = new Map<string, number>();
  if (!card.tolls) return out;
  for (const edgeId of route) {
    const parts = stretches?.edges[edgeId];
    if (!parts) return null;
    for (const p of parts) {
      const cls = card.tolls.find((c) =>
        pattern(c.match).test(`${p.ref} | ${p.name}`),
      );
      if (!cls) return null;
      out.set(cls.id, (out.get(cls.id) ?? 0) + p.metres);
    }
  }
  return out;
}

/** Change in metres per toll class from one route to another, in card order. */
export function tollDelta(
  card: RateCard,
  stretches: RoadStretches | undefined,
  from: readonly string[],
  to: readonly string[],
): PlanQuantities["toll"] {
  const a = tollMetres(card, stretches, from);
  const b = tollMetres(card, stretches, to);
  if (!a || !b) return null;
  return (card.tolls ?? []).map((c) => ({
    classId: c.id,
    metres: (b.get(c.id) ?? 0) - (a.get(c.id) ?? 0),
  }));
}

/**
 * Metres on each toll class over several routes driven in addition to the
 * plan's original roads (a new truck's whole trip, say), in card order. Null
 * when any road's stretches are unknown.
 */
export function tollOn(
  card: RateCard,
  stretches: RoadStretches | undefined,
  routes: readonly (readonly string[])[],
): PlanQuantities["toll"] {
  const sum = new Map<string, number>();
  for (const route of routes) {
    const m = tollMetres(card, stretches, route);
    if (!m) return null;
    for (const [id, metres] of m) sum.set(id, (sum.get(id) ?? 0) + metres);
  }
  return (card.tolls ?? []).map((c) => ({
    classId: c.id,
    metres: sum.get(c.id) ?? 0,
  }));
}

// ---- Comparing options ----------------------------------------------------

const STRATEGY_ORDER: Record<Strategy, number> = {
  wait: 0,
  detour: 1,
  substitute: 2,
  pickup: 3,
  split: 4,
};

const worstLate = (o: RecoveryOption) =>
  Math.max(...o.arrivals.map((a) => a.minutesLate));

/**
 * Feasible options cheapest first (then least late, then the simpler
 * strategy), rejected ones after. The cheapest feasible option is
 * recommended; the comparison is partial when any feasible option has an
 * unknown cost.
 */
export function compareOptions(
  orderId: string,
  minute: number,
  options: RecoveryOption[],
  routesConsidered = 0,
): RecoveryComparison {
  const sorted = [...options].sort(
    (a, b) =>
      Number(b.feasible) - Number(a.feasible) ||
      (a.feasible ? a.totalPaise - b.totalPaise : 0) ||
      worstLate(a) - worstLate(b) ||
      STRATEGY_ORDER[a.strategy] - STRATEGY_ORDER[b.strategy] ||
      a.id.localeCompare(b.id),
  );
  const feasible = sorted.filter((o) => o.feasible);
  const best = feasible[0];
  return {
    orderId,
    minute,
    options: sorted,
    recommendedId: best?.id ?? null,
    partial: feasible.some((o) => o.partial),
    savings: best
      ? feasible.slice(1).map((o) => ({
          optionId: o.id,
          paise: o.totalPaise - best.totalPaise,
          partial: o.partial || best.partial,
        }))
      : [],
    routesConsidered,
  };
}
