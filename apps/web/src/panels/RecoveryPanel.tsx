import { useMemo } from "react";
import type {
  NetworkSnapshot,
  OpsFigure,
  RateCard,
  RecoveryComparison,
  RecoveryOption,
  WarehouseOps,
} from "../../../../packages/contracts/src/index";
import {
  MAX_DETOUR_ROADS,
  MAX_DETOURS,
  previewPlan,
} from "../../../../packages/engine/src/index";
import {
  BASIS_LABEL,
  RECOVERY_CONTEXT,
  cardRates,
  duration,
  lineText,
  money,
  rateTerms,
  rateValue,
} from "../costs";
import { Pill } from "./NetworkPanel";

/** How each kind of plan is named where it does not apply. */
const NOT_OFFERED_LABEL: Record<RecoveryOption["strategy"], string> = {
  wait: "Waiting",
  detour: "Another route",
  substitute: "Another warehouse",
  pickup: "A passing truck",
  split: "Splitting the order",
};

/** What the comparison measures, and every rate behind it, with sources. */
function HowCosts(props: { card: RateCard; s: NetworkSnapshot }) {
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
      `${ops.unloadSecondsPerUnit.value} seconds a unit`,
    ],
    [
      "Loading",
      ops.loadSecondsPerUnit,
      `${ops.loadSecondsPerUnit.value} seconds a unit`,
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
        number of units to the customer by a route with no closed road. Stock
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
function namesFor(s: NetworkSnapshot, o: RecoveryOption) {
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

/**
 * The stock a plan would move by the end of the day, worked out on a copy of
 * the run: nothing changes until it is approved.
 */
function PreviewStock(props: {
  option: RecoveryOption;
  s: NetworkSnapshot;
  minute: number;
}) {
  const { option: o, s } = props;
  const { name } = namesFor(s, o);
  const preview = useMemo(
    () =>
      o.feasible ? previewPlan(s, o, props.minute, RECOVERY_CONTEXT.ops) : null,
    [s, o, props.minute],
  );
  if (preview?.ok !== true) return null;
  const changed = preview.preview.stock.filter(
    (r) =>
      r.with.available !== r.without.available ||
      r.with.stored !== r.without.stored,
  );
  if (!changed.length) return null;
  return (
    <p className="mt-1" data-testid="preview-stock">
      Stock at the end of the day, without this plan → with it:{" "}
      {changed
        .map((r) => {
          const parts: string[] = [];
          if (r.with.available !== r.without.available) {
            parts.push(
              `on the shelf ${r.without.available} → ${r.with.available}`,
            );
          }
          if (r.with.stored !== r.without.stored) {
            parts.push(`stored ${r.without.stored} → ${r.with.stored}`);
          }
          return `${name(r.warehouseId)} ${parts.join(", ")}`;
        })
        .join("; ")}
      . {preview.preview.totalUnits.after} units in the network either way.
    </p>
  );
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
      {n.truck(st.vehicleId)} takes its {st.units} units to{" "}
      {n.name(st.warehouseId)}, arriving {at(st.arriveMinute)}. They are
      unloaded ({duration(st.unloadMinutes)}
      {st.unloadStartMinute > st.arriveMinute &&
        `, from ${at(st.unloadStartMinute)} when receiving opens`}
      ) and stored for {st.storedDays} day
      {st.storedDays === 1 ? "" : "s"}. {st.disposition}
    </li>
  );
}

/** A warehouse sending units to the customer on its own truck. */
function SupplyStep(props: {
  sp: Supply;
  n: ReturnType<typeof namesFor>;
  at: (minute: number) => string;
}) {
  const { sp, n, at } = props;
  return (
    <li>
      {n.name(sp.warehouseId)} loads {sp.units} units from its free stock onto{" "}
      {n.truck(sp.vehicleId)} ({duration(sp.loadMinutes)}, from{" "}
      {at(sp.loadStartMinute)}), which leaves at {at(sp.departMinute)} and
      reaches {n.customer} at {at(sp.arriveMinute)}.
    </li>
  );
}

/** What a substitution does, step by step, and the stock it would move. */
function SubstitutionSteps(props: {
  option: RecoveryOption;
  s: NetworkSnapshot;
  minute: number;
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
      <PreviewStock option={o} s={s} minute={props.minute} />
    </div>
  );
}

/** A split delivery: the load stored, and two warehouses each sending part. */
function SplitSteps(props: {
  option: RecoveryOption;
  s: NetworkSnapshot;
  minute: number;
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
        Together they send {total} units; the order arrives with the later
        truck.
      </p>
      <PreviewStock option={o} s={s} minute={props.minute} />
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
  minute: number;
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
          {cargo} takes its {p.cargo.units} units to {hub}, arriving{" "}
          {at(p.cargo.arriveMinute)}.
        </li>
        <li>
          {passing}, on its way to {dest} with {p.carrier.units} units of its
          own, reaches {hub} at {at(p.carrier.arriveHubMinute)}. From{" "}
          {at(p.transfer.startMinute)} the load is moved across: unloading{" "}
          {duration(p.transfer.unloadMinutes)}, loading{" "}
          {duration(p.transfer.loadMinutes)}. It goes on last, so it comes off
          first.
        </li>
        <li>
          {passing} delivers the {p.cargo.units} units to {n.customer} at{" "}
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
              `${n.name(l.fromId)} to ${n.name(l.toId)} ${l.units} units, ${kg(l.grams)}`,
          )
          .join("; ")}
        . It takes {kg(p.capacityGrams)}.
      </p>
      <PreviewStock option={o} s={s} minute={props.minute} />
    </div>
  );
}

function OptionCard(props: {
  option: RecoveryOption;
  recommended: boolean;
  /** Extra cost against the recommended option. */
  more: number | null;
  s: NetworkSnapshot;
  minute: number;
  at: (minute: number) => string;
}) {
  const { option: o, s, at } = props;
  const arrival = o.arrivals[0]!;
  // Plans that move loads between trucks or warehouses list their own steps;
  // a road plan lists its roads.
  const roads =
    o.substitution || o.split || o.pickup
      ? []
      : o.changes.reroutes.flatMap((r) =>
          r.route.map(
            (id) => s.roads.edges.find((e) => e.id === id)?.name ?? id,
          ),
        );
  return (
    <li
      className={`min-w-0 rounded-xl border p-3 ${
        props.recommended
          ? "border-emerald-300 bg-emerald-50"
          : "border-slate-200"
      }`}
      data-testid={`option-${o.strategy}`}
      data-recommended={props.recommended}
      data-feasible={o.feasible}
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{o.title}</span>
        {props.recommended && (
          <Pill tone="emerald">
            {o.partial ? "Lowest known cost" : "Cheapest"}
          </Pill>
        )}
        {!o.feasible && <Pill tone="red">Not possible</Pill>}
        {o.feasible && o.approvals.length > 0 && (
          <Pill tone="amber">Needs your approval</Pill>
        )}
      </div>
      {!o.feasible ? null : (
        <>
          <p className="mt-1 text-slate-700" data-testid="option-summary">
            Arrives {at(arrival.eta)} ·{" "}
            {arrival.minutesLate > 0
              ? `${duration(arrival.minutesLate)} late`
              : "on time"}{" "}
            · extra cost{" "}
            <span className="font-semibold">{money(o.totalPaise)}</span>
            {o.partial && " plus unknown costs"}
            {props.more !== null &&
              props.more > 0 &&
              ` (${money(props.more)} more than the cheapest)`}
          </p>
          {roads.length > 0 && (
            <p className="mt-1 text-xs text-slate-600">
              Roads: {roads.join(" → ")}
            </p>
          )}
          {o.substitution && (
            <SubstitutionSteps option={o} s={s} minute={props.minute} at={at} />
          )}
          {o.split && (
            <SplitSteps option={o} s={s} minute={props.minute} at={at} />
          )}
          {o.pickup && (
            <PickupSteps option={o} s={s} minute={props.minute} at={at} />
          )}
          {o.approvals.map((a) => (
            <p
              key={a.orderId}
              className="mt-1 text-xs text-amber-800"
              data-testid="approval"
            >
              {a.message} Its late penalty, {money(a.penaltyPaise)}, is included
              in the extra cost.
            </p>
          ))}
          {o.costs.length > 0 ? (
            <ul className="mt-1 list-disc pl-5 text-xs text-slate-700">
              {o.costs.map((l) => (
                <li key={`${l.rateKey}-${l.label}`}>{lineText(l)}</li>
              ))}
            </ul>
          ) : (
            <p className="mt-1 text-xs text-slate-600">No extra cost.</p>
          )}
        </>
      )}
      {o.rejections.map((r) => (
        <p key={r.message} className="mt-1 text-xs text-red-700">
          {r.message}
          {r.untilMinute !== undefined &&
            ` It reopens at ${at(r.untilMinute)}.`}
        </p>
      ))}
      {o.warnings.map((w) => (
        <p key={w} className="mt-1 text-xs text-amber-800">
          {w}
        </p>
      ))}
    </li>
  );
}

/**
 * The options for each order at risk: arrival, lateness and the itemised
 * extra cost of each, cheapest first, with the rates behind them.
 */
export function RecoveryPanel(props: {
  comparisons: RecoveryComparison[];
  s: NetworkSnapshot;
  what: (orderId: string) => string;
  at: (minute: number) => string;
}) {
  const { comparisons, s, at } = props;
  if (!comparisons.length) return null;
  return (
    <div className="mt-4 grid gap-4" data-testid="recovery">
      {comparisons.map((c) => {
        const best = c.options.find((o) => o.id === c.recommendedId);
        return (
          <section
            key={c.orderId}
            className="min-w-0"
            data-testid={`recovery-${c.orderId}`}
          >
            <h3 className="text-sm font-semibold">
              What you could do about the {props.what(c.orderId)}
            </h3>
            <p className="mt-1 text-xs text-slate-600">
              Extra cost of each option over the trip as planned, cheapest
              first. Nothing changes until a plan is approved.
            </p>
            {c.partial && (
              <p className="mt-1 text-xs text-amber-800" data-testid="partial">
                Some costs are unknown, so this comparison is partial.
              </p>
            )}
            {!best && (
              <p className="mt-1 text-xs text-red-700">
                No option can deliver this order today.
              </p>
            )}
            <ol className="mt-2 grid gap-2 text-sm">
              {c.options.map((o) => (
                <OptionCard
                  key={o.id}
                  option={o}
                  recommended={o.id === c.recommendedId}
                  more={
                    best && o.feasible ? o.totalPaise - best.totalPaise : null
                  }
                  s={s}
                  minute={c.minute}
                  at={at}
                />
              ))}
            </ol>
            {c.notOffered.length > 0 && (
              <ul
                className="mt-2 grid gap-1 text-xs text-slate-600"
                data-testid="not-offered"
              >
                {c.notOffered.map((n) => (
                  <li key={`${n.strategy}-${n.reason}`}>
                    {NOT_OFFERED_LABEL[n.strategy]}: {n.reason}
                  </li>
                ))}
              </ul>
            )}
          </section>
        );
      })}
      <HowCosts card={RECOVERY_CONTEXT.rates} s={s} />
    </div>
  );
}
