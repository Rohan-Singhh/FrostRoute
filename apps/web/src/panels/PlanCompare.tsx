import { useState } from "react";
import {
  MAX_PENALTY_PAISE_PER_HOUR,
  type NetworkSnapshot,
  type OrderPlans,
  type PenaltyOverride,
  type PlanProposal,
  type RecoveryOption,
} from "../../../../packages/contracts/src/index";
import { RECOVERY_CONTEXT, duration, lineText, money } from "../costs";
import {
  penaltyInput,
  proposalStatus,
  savingText,
  shortId,
  stockChanges,
  stopText,
} from "../plans";
import { Pill } from "./NetworkPanel";
import { HowCosts, NOT_OFFERED_LABEL, PlanSteps } from "./RecoveryPanel";

/** One plan picked for preview: it is drawn on the map, nothing is changed. */
export interface PlanSelection {
  orderId: string;
  optionId: string;
}

export interface PlansState {
  proposal: PlanProposal | null;
  busy: boolean;
  error: string | null;
}

const lateText = (minutes: number) =>
  minutes > 0 ? `${duration(minutes)} late` : "on time";

const costText = (o: RecoveryOption) =>
  `${money(o.totalPaise)}${o.partial ? " plus unknown costs" : ""}`;

/** What one plan would change: stops, arrivals, steps, stock, rupees. */
function PlanDetail(props: {
  proposal: PlanProposal;
  plans: OrderPlans;
  option: RecoveryOption;
  s: NetworkSnapshot;
  what: (orderId: string) => string;
  at: (minute: number) => string;
}) {
  const { proposal, plans, option: o, s, at } = props;
  const stops = plans.stops.find((x) => x.optionId === o.id)?.stops ?? [];
  const preview = plans.previews.find((p) => p.optionId === o.id);
  const stock = preview ? stockChanges(s, preview) : [];
  const saving = savingText(
    plans.againstBaseline.find((b) => b.optionId === o.id),
  );
  return (
    <div
      className="mt-2 grid min-w-0 gap-2 rounded-lg bg-white p-3 text-xs text-slate-700"
      data-testid="plan-detail"
    >
      <p className="text-slate-500">
        Plan{" "}
        <code className="[overflow-wrap:anywhere]">
          {shortId(proposal.planId)}/{o.id}
        </code>
        . Shown on the map as a preview: nothing changes until a plan is
        approved.
      </p>
      <div>
        <p className="font-medium">What changes</p>
        {stops.length ? (
          <ul className="list-disc pl-5" data-testid="plan-stops">
            {stops.map((stop, i) => (
              <li key={i}>{stopText(s, stop)}</li>
            ))}
          </ul>
        ) : (
          <p data-testid="plan-stops">
            No stop changes: the truck keeps its planned roads and waits where
            the fog stops it.
          </p>
        )}
        {(o.substitution || o.split || o.pickup) && (
          <p className="mt-1 font-medium">Step by step</p>
        )}
        <PlanSteps option={o} s={s} at={at} />
      </div>
      <div>
        <p className="font-medium">Arrivals</p>
        <ul className="list-disc pl-5" data-testid="plan-arrivals">
          {o.arrivals.map((a) => (
            <li key={a.orderId}>
              {props.what(a.orderId)}: planned {at(a.plannedEta)}, with this
              plan {at(a.eta)}, {lateText(a.minutesLate)}
              {a.plannedMinutesLate !== a.minutesLate &&
                a.plannedMinutesLate > 0 &&
                ` (${lateText(a.plannedMinutesLate)} before)`}
              .
            </li>
          ))}
        </ul>
      </div>
      {o.feasible && (
        <div data-testid="plan-stock">
          <p className="font-medium">
            Stock at the end of the day, without this plan → with it
          </p>
          {stock.length ? (
            <ul className="list-disc pl-5">
              {stock.map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ul>
          ) : (
            <p>No stock moves between warehouses.</p>
          )}
          {preview && (
            <p>
              {preview.totalUnits.after} units in the network either way
              (simulated stock).
            </p>
          )}
        </div>
      )}
      {o.feasible && (
        <div>
          <p className="font-medium">Extra cost over the trip as planned</p>
          {o.costs.length ? (
            <ul className="list-disc pl-5" data-testid="plan-costs">
              {o.costs.map((l) => (
                <li key={`${l.rateKey}-${l.label}`}>{lineText(l)}</li>
              ))}
            </ul>
          ) : (
            <p data-testid="plan-costs">No extra cost.</p>
          )}
          <p className="mt-1">
            Total <span className="font-semibold">{costText(o)}</span>
            {saving && `. ${saving}`}.
          </p>
        </div>
      )}
      {o.approvals.map((a) => (
        <p key={a.orderId} className="text-amber-800" data-testid="approval">
          {a.message} Its late penalty, {money(a.penaltyPaise)}, is included in
          the extra cost.
        </p>
      ))}
      {o.rejections.map((r) => (
        <p key={r.message} className="text-red-700">
          {r.message}
          {r.untilMinute !== undefined &&
            ` It reopens at ${at(r.untilMinute)}.`}
        </p>
      ))}
      {o.warnings.map((w) => (
        <p key={w} className="text-amber-800">
          {w}
        </p>
      ))}
    </div>
  );
}

/** One order's ranked plans: baseline, rows to preview, and why any failed. */
function OrderPlansView(props: {
  proposal: PlanProposal;
  plans: OrderPlans;
  s: NetworkSnapshot;
  selected: PlanSelection | null;
  onSelect: (sel: PlanSelection | null) => void;
  what: (orderId: string) => string;
  at: (minute: number) => string;
}) {
  const { plans, at } = props;
  const c = plans.comparison;
  const baseline = c.options.find((o) => o.id === plans.baselineId);
  return (
    <section className="min-w-0" data-testid={`plans-${c.orderId}`}>
      <h3 className="text-sm font-semibold">
        Plans for the {props.what(c.orderId)}
      </h3>
      {baseline ? (
        <p className="mt-1 text-xs text-slate-700" data-testid="baseline">
          Baseline, waiting it out: arrives {at(baseline.arrivals[0]!.eta)},{" "}
          {lateText(baseline.arrivals[0]!.minutesLate)}, extra cost{" "}
          {costText(baseline)}. Savings below are measured against it.
        </p>
      ) : (
        <p className="mt-1 text-xs text-slate-700" data-testid="baseline">
          Waiting it out is not possible, so there is no baseline to measure
          savings against.
        </p>
      )}
      {c.partial && (
        <p className="mt-1 text-xs text-amber-800" data-testid="partial">
          Some costs are unknown, so this comparison is partial: plans are
          ranked by their known costs, and no saving is claimed for a plan with
          unknown costs.
        </p>
      )}
      {plans.review && (
        <div
          className="mt-2 rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-900"
          data-testid="dispatch-review"
        >
          <p className="font-medium">{plans.review.message}</p>
          <ul className="mt-1 list-disc pl-5">
            {plans.review.constraints.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
        </div>
      )}
      <ol className="mt-2 grid gap-2 text-sm">
        {c.options.map((o, i) => {
          const picked =
            props.selected?.orderId === c.orderId &&
            props.selected.optionId === o.id;
          const best = o.id === c.recommendedId;
          const saving = savingText(
            plans.againstBaseline.find((b) => b.optionId === o.id),
          );
          return (
            <li
              key={o.id}
              className={`min-w-0 rounded-xl border p-2 ${
                picked
                  ? "border-sky-400 bg-sky-50"
                  : best
                    ? "border-emerald-300 bg-emerald-50"
                    : "border-slate-200"
              }`}
              data-testid={`plan-row-${o.strategy}`}
              data-option={o.id}
              data-recommended={best}
              data-feasible={o.feasible}
              data-selected={picked}
            >
              <button
                type="button"
                className="w-full cursor-pointer text-left"
                aria-pressed={picked}
                onClick={() =>
                  props.onSelect(
                    picked ? null : { orderId: c.orderId, optionId: o.id },
                  )
                }
              >
                <span className="flex flex-wrap items-center gap-2">
                  <span className="text-xs text-slate-500">{i + 1}.</span>
                  <span className="font-medium">{o.title}</span>
                  {best && (
                    <Pill tone="emerald">
                      {c.partial
                        ? "Best known cost of those evaluated"
                        : "Best of those evaluated"}
                    </Pill>
                  )}
                  {!o.feasible && <Pill tone="red">Not possible</Pill>}
                  {o.feasible && o.approvals.length > 0 && (
                    <Pill tone="amber">Needs your approval</Pill>
                  )}
                </span>
                <span
                  className="mt-1 block text-xs text-slate-700"
                  data-testid="plan-summary"
                >
                  {o.feasible
                    ? `Arrives ${at(o.arrivals[0]!.eta)} · ${lateText(o.arrivals[0]!.minutesLate)} · extra cost ${costText(o)}${saving ? ` · ${saving}` : ""}`
                    : (o.rejections[0]?.message ?? "Ruled out.")}
                </span>
              </button>
              {picked && (
                <PlanDetail
                  proposal={props.proposal}
                  plans={plans}
                  option={o}
                  s={props.s}
                  what={props.what}
                  at={at}
                />
              )}
            </li>
          );
        })}
      </ol>
      {plans.omitted > 0 && (
        <p className="mt-1 text-xs text-slate-600">
          {plans.omitted} lower-ranked plan{plans.omitted === 1 ? "" : "s"} not
          shown.
        </p>
      )}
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
}

/** "What if lateness cost more?": a comparison-only late penalty per order. */
function PenaltyWhatIf(props: {
  s: NetworkSnapshot;
  orderIds: string[];
  current: PenaltyOverride[];
  busy: boolean;
  what: (orderId: string) => string;
  onCompare: (penalties: PenaltyOverride[]) => void;
}) {
  const { s } = props;
  const own = (id: string) =>
    s.orders.find((o) => o.id === id)?.latePenaltyPaisePerHour ?? 0;
  const [text, setText] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      props.orderIds.map((id) => [
        id,
        String(
          (props.current.find((p) => p.orderId === id)?.paisePerHour ??
            own(id)) / 100,
        ),
      ]),
    ),
  );
  const parsed = props.orderIds.map((id) => ({
    orderId: id,
    paise: penaltyInput(text[id] ?? "", MAX_PENALTY_PAISE_PER_HOUR),
  }));
  const valid = parsed.every((p) => p.paise !== null);
  const changed = parsed
    .filter((p) => p.paise !== null && p.paise !== own(p.orderId))
    .map((p) => ({ orderId: p.orderId, paisePerHour: p.paise! }));
  return (
    <details className="text-xs text-slate-700" data-testid="what-if">
      <summary className="cursor-pointer text-slate-500 underline decoration-dotted">
        What if lateness cost more?
      </summary>
      <div className="mt-2 grid max-w-xl gap-2">
        <p>
          Try another late penalty to see whether the ranking changes. It is
          used for this comparison only; the order&apos;s contract is not
          changed.
        </p>
        {props.orderIds.map((id) => (
          <label key={id} className="grid gap-1">
            <span>
              Late penalty for the {props.what(id)}, rupees per hour (contract:{" "}
              {money(own(id))})
            </span>
            <input
              className="w-40 rounded border border-slate-300 px-2 py-1"
              inputMode="numeric"
              value={text[id] ?? ""}
              onChange={(e) => setText({ ...text, [id]: e.target.value })}
              data-testid={`penalty-${id}`}
            />
          </label>
        ))}
        {!valid && (
          <p className="text-red-700">
            Enter whole rupees, up to {money(MAX_PENALTY_PAISE_PER_HOUR)} an
            hour.
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="cursor-pointer rounded-lg border border-slate-300 px-3 py-1.5 disabled:opacity-50"
            disabled={!valid || props.busy}
            onClick={() => props.onCompare(changed)}
            data-testid="compare-what-if"
          >
            Compare with these penalties
          </button>
          {props.current.length > 0 && (
            <button
              type="button"
              className="cursor-pointer rounded-lg border border-slate-300 px-3 py-1.5 disabled:opacity-50"
              disabled={props.busy}
              onClick={() => {
                setText(
                  Object.fromEntries(
                    props.orderIds.map((id) => [id, String(own(id) / 100)]),
                  ),
                );
                props.onCompare([]);
              }}
            >
              Back to contract penalties
            </button>
          )}
        </div>
      </div>
    </details>
  );
}

/**
 * The dispatcher's comparison: every plan for every order at risk, worked out
 * on the server from one frozen copy of the run and stored under a plan ID,
 * ranked best first. Clicking a row previews that plan on the map and lists
 * what it would change; the committed routes stay as they are.
 */
export function PlanCompare(props: {
  s: NetworkSnapshot;
  stateVersion: number;
  /** The simulation minute shown now. */
  minute: number;
  atRisk: string[];
  state: PlansState;
  selected: PlanSelection | null;
  onSelect: (sel: PlanSelection | null) => void;
  onCompare: (penalties: PenaltyOverride[]) => void;
  what: (orderId: string) => string;
  at: (minute: number) => string;
}) {
  const { s, state, at } = props;
  const p = state.proposal;
  if (!p && !props.atRisk.length) return null;
  const status = p ? proposalStatus(p, props.stateVersion, Date.now()) : null;
  const moved = p ? props.minute - Math.floor(p.minute) : 0;
  return (
    <div className="mt-4 grid min-w-0 gap-3" data-testid="plan-compare">
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          className="cursor-pointer rounded-lg bg-slate-900 px-4 py-2 text-sm text-white disabled:opacity-50"
          disabled={state.busy}
          onClick={() => props.onCompare(p?.penalties ?? [])}
          data-testid="compare-plans"
        >
          {state.busy
            ? "Working out plans…"
            : p
              ? "Compare again"
              : "Compare recovery plans"}
        </button>
        <p className="min-w-0 flex-1 text-xs text-slate-600">
          {p
            ? "Click a plan to see it on the map and what it would change."
            : "Work out every way to recover the orders at risk from the run as it stands now, ranked best first. Nothing changes until a plan is approved."}
        </p>
      </div>
      {state.error && (
        <p role="alert" className="text-xs text-red-700">
          {state.error}
        </p>
      )}
      {p && (
        <>
          <p
            className="text-xs text-slate-500 [overflow-wrap:anywhere]"
            data-testid="plan-meta"
          >
            Plan set <code>{shortId(p.planId)}</code> · worked out at{" "}
            {at(p.minute)} from saved state version {p.stateVersion} · valid
            until {new Date(p.expiresAt).toLocaleTimeString()} your time ·{" "}
            {p.evaluated} plan{p.evaluated === 1 ? "" : "s"} evaluated · request{" "}
            <code>{p.requestId}</code>
            {p.penalties.length > 0 && (
              <>
                {" "}
                <Pill tone="amber">What-if penalty</Pill>
              </>
            )}
          </p>
          {status !== "current" && (
            <p className="text-xs text-amber-800" data-testid="plan-stale">
              {status === "run-changed"
                ? `The run has changed since (it is at state version ${props.stateVersion}). Compare again before choosing.`
                : "These plans have expired. Compare again before choosing."}
            </p>
          )}
          {status === "current" && moved >= 1 && (
            <p className="text-xs text-amber-800" data-testid="plan-moved">
              The clock has moved on {duration(moved)} since; the trucks are
              further along now. Compare again for plans from where they are.
            </p>
          )}
          {!p.orders.length && (
            <p className="text-sm text-slate-700">
              No order was at risk at {at(p.minute)}, so there was nothing to
              recover.
            </p>
          )}
          {p.orders.map((o) => (
            <OrderPlansView
              key={o.comparison.orderId}
              proposal={p}
              plans={o}
              s={s}
              selected={props.selected}
              onSelect={props.onSelect}
              what={props.what}
              at={at}
            />
          ))}
          {p.orders.length > 0 && (
            <PenaltyWhatIf
              key={p.planId}
              s={s}
              orderIds={p.orders.map((o) => o.comparison.orderId)}
              current={p.penalties}
              busy={state.busy}
              what={props.what}
              onCompare={props.onCompare}
            />
          )}
          <details className="text-xs text-slate-700" data-testid="rank-note">
            <summary className="cursor-pointer text-slate-500 underline decoration-dotted">
              How plans are ranked
            </summary>
            <p className="mt-2 max-w-3xl">
              Every kind of plan is worked out from the same copy of the run:
              waiting, other routes, another warehouse, a passing truck and a
              split order. A plan that breaks a hard rule (a closed road, too
              little free stock, no free truck, another hard deadline missed,
              arriving after the day ends) is ruled out and its reasons are
              shown. The rest are ranked by how many priority orders they leave
              undelivered today, then by extra cost, then by total lateness
              across every order they touch, and finally by a fixed plan ID, so
              the same input always gives the same order. The first is the best
              of the plans evaluated here, not a guaranteed best. Lateness is
              already priced by each order&apos;s late penalty.
            </p>
          </details>
        </>
      )}
      <HowCosts card={RECOVERY_CONTEXT.rates} s={s} />
    </div>
  );
}
