import type {
  NetworkSnapshot,
  OpsFigure,
  RateCard,
  RecoveryOption,
  WarehouseOps,
} from "../../../../packages/contracts/src/index";
import {
  MAX_DETOUR_ROADS,
  MAX_DETOURS,
} from "../../../../packages/engine/src/index";
import {
  BASIS_LABEL,
  RECOVERY_CONTEXT,
  cardRates,
  duration,
  money,
  rateTerms,
  rateValue,
} from "../costs";
import { Pill } from "./NetworkPanel";

/**
 * Shared pieces for showing recovery plans: the steps of a plan that moves
 * loads between trucks or warehouses, and the "How costs are worked out"
 * note with every rate and its source. PlanCompare lays them out.
 */

/** How each kind of plan is named where it does not apply. */
export const NOT_OFFERED_LABEL: Record<RecoveryOption["strategy"], string> = {
  wait: "Waiting",
  detour: "Another route",
  substitute: "Another warehouse",
  pickup: "A passing truck",
  split: "Splitting the order",
  rescue: "A relief truck",
  recover: "Supplying and recovering the load",
};

/** What the comparison measures, and every rate behind it, with sources. */
export function HowCosts(props: { card: RateCard; s: NetworkSnapshot }) {
  const { card, s } = props;
  const driverIncluded = card.distance.includes.includes("driver");
  return (
    <details className="mt-3 text-xs text-slate-700" data-testid="cost-note">
      <summary className="cursor-pointer text-slate-500 underline decoration-dotted">
        How costs are worked out
      </summary>
      <div className="mt-2 grid max-w-3xl gap-2">
        <p>
          Each option is compared with the rest of the trip as planned, with no
          fog, from the next place the truck reaches: a truck cannot turn round
          in the middle of a road. Only extra costs count; distance already
          driven and time already spent are not. A minus sign is a cost the
          option avoids. Fuel is counted once, in the diesel rate;{" "}
          {driverIncluded
            ? "that rate also covers the driver."
            : "the driver is paid by the hour for extra driving and for waiting."}{" "}
          Detours are every route of up to {MAX_DETOUR_ROADS} roads that visits
          no place twice and avoids closed roads; the {MAX_DETOURS} cheapest are
          shown. Trucks, stock and orders are simulated; the rates below are
          real where a source was found.
        </p>
        <ul className="grid gap-2" data-testid="rates">
          {cardRates(card).map(({ key, rate }) => (
            <li key={key} data-testid={`rate-${key}`} className="min-w-0">
              <span className="font-medium">{rate.label}</span>:{" "}
              {rateValue(rate.paise, rate.per, rate.unit)}{" "}
              <Pill
                tone={
                  rate.basis === "sourced"
                    ? "emerald"
                    : rate.basis === "derived"
                      ? "sky"
                      : rate.basis === "unknown"
                        ? "red"
                        : "amber"
                }
              >
                {BASIS_LABEL[rate.basis]}
              </Pill>
              <span className="block text-slate-600">
                {rate.note} {rate.rounding} {rateTerms(rate)}
              </span>
              {rate.sources.map((src) => (
                <a
                  key={src.url}
                  href={src.url}
                  target="_blank"
                  rel="noreferrer"
                  className="block text-sky-700 underline [overflow-wrap:anywhere]"
                >
                  {src.title} (read {src.seen})
                </a>
              ))}
            </li>
          ))}
          <li data-testid="rate-late-penalty">
            <span className="font-medium">Late delivery penalty</span>: each
            order&apos;s own rate (
            {s.orders
              .map(
                (o) =>
                  `${s.locations.find((l) => l.id === o.customerId)?.name ?? o.customerId} ${money(o.latePenaltyPaisePerHour)} per hour`,
              )
              .join(", ")}
            ) <Pill tone="amber">{BASIS_LABEL.contract}</Pill>
            <span className="block text-slate-600">
              {card.latePenalty.note} {card.latePenalty.rounding}
            </span>
          </li>
        </ul>
        {RECOVERY_CONTEXT.stretches && (
          <p className="text-slate-600">{RECOVERY_CONTEXT.stretches.source}</p>
        )}
        {RECOVERY_CONTEXT.ops && <HowStoring ops={RECOVERY_CONTEXT.ops} />}
        <p data-testid="pickup-note">
          <span className="font-medium">A passing truck.</span> A truck already
          on its way elsewhere may stop at a transfer hub on its route (loads
          are never moved between trucks at a roadside junction or a
          customer&apos;s gate), take the delayed load on and deliver it to the
          customer before going on to its own destination. The move starts once
          both trucks are at the hub and takes the unloading time plus the
          loading time above; the load goes on last so it comes off first. The
          truck&apos;s weight limit is checked for every part of the trip. A
          truck stuck on a closed road cannot hand a load over. If the stop
          would make the passing truck&apos;s own order late, a hard deadline
          rules it out and a soft one needs your explicit approval, with its
          penalty counted. Unloading counts as handling, loading as dispatch
          handling, and the passing truck&apos;s time at the hub as waiting.
        </p>
        <p data-testid="split-note">
          <span className="font-medium">Splitting an order.</span> Only when no
          single warehouse can send the whole load, and only for orders that may
          arrive in more than one delivery and goods that are interchangeable:
          two warehouses, at most, each send part on their own free truck. A
          split that cannot make up the full quantity is ruled out: the order
          must arrive in full. It is costed as a substitution with two
          replacement trips.
        </p>
      </div>
    </details>
  );
}

/** The rules and figures behind storing a load and supplying from elsewhere. */
function HowStoring(props: { ops: WarehouseOps }) {
  const { ops } = props;
  const figures: [string, OpsFigure, string][] = [
    [
      "Unloading",
      ops.unloadSecondsPerUnit,
      `${ops.unloadSecondsPerUnit.value} seconds a carton`,
    ],
    [
      "Loading",
      ops.loadSecondsPerUnit,
      `${ops.loadSecondsPerUnit.value} seconds a carton`,
    ],
    [
      "Storage time",
      ops.storageDays,
      `${ops.storageDays.value} day${ops.storageDays.value === 1 ? "" : "s"}`,
    ],
  ];
  return (
    <div data-testid="storing-note" className="grid gap-2">
      <p>
        <span className="font-medium">Storing the load elsewhere.</span> The
        truck takes its load to a warehouse it can reach on open roads (one on
        its route first), within that warehouse&apos;s receiving hours and
        space; another warehouse with enough free stock, permission to supply
        other sites&apos; orders and a free truck of its own sends the same
        number of cartons to the customer by a route with no closed road. Stock
        set aside for other orders is never used. The diverted truck pays only
        for roads off its route; the distance it no longer drives is not counted
        as a saving, because its trip home then differs and is not modelled. The
        replacement truck&apos;s whole trip is extra, one way.{" "}
        {ops.disposition.text}
      </p>
      <ul className="grid gap-1">
        {figures.map(([label, f, value]) => (
          <li key={label} className="min-w-0">
            <span className="font-medium">{label}</span>: {value}{" "}
            <Pill tone={f.basis === "sourced" ? "emerald" : "amber"}>
              {BASIS_LABEL[f.basis]}
            </Pill>
            <span className="block text-slate-600">{f.note}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Names for places, trucks and an option's customer. */
export function namesFor(s: NetworkSnapshot, o: RecoveryOption) {
  const name = (id: string) =>
    s.locations.find((l) => l.id === id)?.name ??
    s.roads.junctions.find((j) => j.id === id)?.name ??
    id;
  const truck = (id: string | null) =>
    s.vehicles.find((v) => v.id === id)?.name ?? "a truck";
  const order = s.orders.find((x) => x.id === o.orderIds[0]);
  const customer = order ? name(order.customerId) : "the customer";
  return { name, truck, customer };
}

type Storage = NonNullable<RecoveryOption["substitution"]>["storage"];
type Supply = NonNullable<RecoveryOption["substitution"]>["supply"];

/** The delayed load taken to a warehouse and stored there. */
function StorageStep(props: {
  st: Storage;
  n: ReturnType<typeof namesFor>;
  at: (minute: number) => string;
}) {
  const { st, n, at } = props;
  return (
    <li>
      {n.truck(st.vehicleId)} takes its {st.units} cartons to{" "}
      {n.name(st.warehouseId)}, arriving {at(st.arriveMinute)}. They are
      unloaded ({duration(st.unloadMinutes)}
      {st.unloadStartMinute > st.arriveMinute &&
        `, from ${at(st.unloadStartMinute)} when receiving opens`}
      ) and stored for {st.storedDays} day
      {st.storedDays === 1 ? "" : "s"}. {st.disposition}
    </li>
  );
}

/** A warehouse sending cartons to the customer on its own truck. */
function SupplyStep(props: {
  sp: Supply;
  n: ReturnType<typeof namesFor>;
  at: (minute: number) => string;
}) {
  const { sp, n, at } = props;
  return (
    <li>
      {n.name(sp.warehouseId)} loads {sp.units} cartons from its free stock onto{" "}
      {n.truck(sp.vehicleId)} ({duration(sp.loadMinutes)}, from{" "}
      {at(sp.loadStartMinute)}), which leaves at {at(sp.departMinute)} and
      reaches {n.customer} at {at(sp.arriveMinute)}.
    </li>
  );
}

/** What a substitution does, step by step. */
function SubstitutionSteps(props: {
  option: RecoveryOption;
  s: NetworkSnapshot;
  at: (minute: number) => string;
}) {
  const { option: o, s, at } = props;
  const sub = o.substitution!;
  const n = namesFor(s, o);
  return (
    <div className="mt-1 text-xs text-slate-700" data-testid="substitution">
      <ol className="list-decimal pl-5">
        <StorageStep st={sub.storage} n={n} at={at} />
        <SupplyStep sp={sub.supply} n={n} at={at} />
      </ol>
    </div>
  );
}

/** A split delivery: the load stored, and two warehouses each sending part. */
function SplitSteps(props: {
  option: RecoveryOption;
  s: NetworkSnapshot;
  at: (minute: number) => string;
}) {
  const { option: o, s, at } = props;
  const split = o.split!;
  const n = namesFor(s, o);
  const total = split.supplies.reduce((sum, p) => sum + p.units, 0);
  return (
    <div className="mt-1 text-xs text-slate-700" data-testid="split">
      <ol className="list-decimal pl-5">
        <StorageStep st={split.storage} n={n} at={at} />
        {split.supplies.map((sp) => (
          <SupplyStep key={sp.warehouseId} sp={sp} n={n} at={at} />
        ))}
      </ol>
      <p className="mt-1">
        Together they send {total} cartons; the order arrives with the later
        truck.
      </p>
    </div>
  );
}

/** "1,800 kg". */
const kg = (grams: number) =>
  `${(grams / 1000).toLocaleString("en-IN", { maximumFractionDigits: 1 })} kg`;

/**
 * A passing-truck pickup: the handover at the hub, the loading order, the
 * load on each part of the trip and the passing truck's own revised arrival.
 */
function PickupSteps(props: {
  option: RecoveryOption;
  s: NetworkSnapshot;
  at: (minute: number) => string;
}) {
  const { option: o, s, at } = props;
  const p = o.pickup!;
  const n = namesFor(s, o);
  const hub = n.name(p.hubId);
  const cargo = n.truck(p.cargo.vehicleId);
  const passing = n.truck(p.carrier.vehicleId);
  const dest = n.name(p.carrier.destinationId);
  const late = p.carrier.arriveMinute - p.carrier.plannedArriveMinute;
  return (
    <div className="mt-1 text-xs text-slate-700" data-testid="pickup">
      <ol className="list-decimal pl-5">
        <li>
          {cargo} takes its {p.cargo.units} cartons to {hub}, arriving{" "}
          {at(p.cargo.arriveMinute)}.
        </li>
        <li>
          {passing}, on its way to {dest} with {p.carrier.units} cartons of its
          own, reaches {hub} at {at(p.carrier.arriveHubMinute)}. From{" "}
          {at(p.transfer.startMinute)} the load is moved across: unloading{" "}
          {duration(p.transfer.unloadMinutes)}, loading{" "}
          {duration(p.transfer.loadMinutes)}. It goes on last, so it comes off
          first.
        </li>
        <li>
          {passing} delivers the {p.cargo.units} cartons to {n.customer} at{" "}
          {at(p.deliverMinute)}, then reaches {dest} at{" "}
          {at(p.carrier.arriveMinute)} instead of{" "}
          {at(p.carrier.plannedArriveMinute)}
          {late > 0 ? ` (${duration(late)} later)` : ""}.
        </li>
      </ol>
      <p className="mt-1" data-testid="pickup-load">
        Load on {passing}:{" "}
        {p.legs
          .map(
            (l) =>
              `${n.name(l.fromId)} to ${n.name(l.toId)} ${l.units} cartons, ${kg(l.grams)}`,
          )
          .join("; ")}
        . It takes {kg(p.capacityGrams)}.
      </p>
    </div>
  );
}

/** The steps of a plan that moves loads between trucks or warehouses; none for a road plan. */
export function PlanSteps(props: {
  option: RecoveryOption;
  s: NetworkSnapshot;
  at: (minute: number) => string;
}) {
  const { option: o } = props;
  if (o.substitution) return <SubstitutionSteps {...props} />;
  if (o.split) return <SplitSteps {...props} />;
  if (o.pickup) return <PickupSteps {...props} />;
  return null;
}
