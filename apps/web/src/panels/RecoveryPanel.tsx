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

/**
 * What a substitution does, step by step, and the stock it would move,
 * worked out on a copy of the run: nothing changes until it is approved.
 */
function SubstitutionSteps(props: {
  option: RecoveryOption;
  s: NetworkSnapshot;
  minute: number;
  at: (minute: number) => string;
}) {
  const { option: o, s, at } = props;
  const sub = o.substitution!;
  const name = (id: string) => s.locations.find((l) => l.id === id)?.name ?? id;
  const truck = (id: string | null) =>
    s.vehicles.find((v) => v.id === id)?.name ?? "a truck";
  const order = s.orders.find((x) => x.id === o.orderIds[0]);
  const customer = order ? name(order.customerId) : "the customer";
  const preview = useMemo(
    () =>
      o.feasible ? previewPlan(s, o, props.minute, RECOVERY_CONTEXT.ops) : null,
    [s, o, props.minute],
  );
  const st = sub.storage;
  const sp = sub.supply;
  const changed =
    preview?.ok === true
      ? preview.preview.stock.filter(
          (r) =>
            r.with.available !== r.without.available ||
            r.with.stored !== r.without.stored,
        )
      : [];
  return (
    <div className="mt-1 text-xs text-slate-700" data-testid="substitution">
      <ol className="list-decimal pl-5">
        <li>
          {truck(st.vehicleId)} takes its {st.units} units to{" "}
          {name(st.warehouseId)}, arriving {at(st.arriveMinute)}. They are
          unloaded ({duration(st.unloadMinutes)}
          {st.unloadStartMinute > st.arriveMinute &&
            `, from ${at(st.unloadStartMinute)} when receiving opens`}
          ) and stored for {st.storedDays} day
          {st.storedDays === 1 ? "" : "s"}. {st.disposition}
        </li>
        <li>
          {name(sp.warehouseId)} loads {sp.units} units from its free stock onto{" "}
          {truck(sp.vehicleId)} ({duration(sp.loadMinutes)}, from{" "}
          {at(sp.loadStartMinute)}), which leaves at {at(sp.departMinute)} and
          reaches {customer} at {at(sp.arriveMinute)}.
        </li>
      </ol>
      {changed.length > 0 && preview?.ok && (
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
      )}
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
  // A substitution lists its own steps; a road plan lists its roads.
  const roads = o.substitution
    ? []
    : o.changes.reroutes.flatMap((r) =>
        r.route.map((id) => s.roads.edges.find((e) => e.id === id)?.name ?? id),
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
          </section>
        );
      })}
      <HowCosts card={RECOVERY_CONTEXT.rates} s={s} />
    </div>
  );
}
