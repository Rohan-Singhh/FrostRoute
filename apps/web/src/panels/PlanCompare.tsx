import { useState, type ReactNode } from "react";
import {
  MAX_PENALTY_PAISE_PER_HOUR,
  type ApprovalReceipt,
  type NetworkSnapshot,
  type OrderPlans,
  type PenaltyOverride,
  type PlanProposal,
  type RecoveryOption,
} from "../../../../packages/contracts/src/index";
import {
  RECOVERY_CONTEXT,
  duration,
  lineDetail,
  lineText,
  money,
} from "../costs";
import {
  penaltyInput,
  proposalStatus,
  savingText,
  shortId,
  stockChanges,
  stockTaken,
  stopText,
} from "../plans";
import type { RefusedAttempt } from "./DecisionLog";
import { Badge, Label } from "../ui";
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

/** Where the last approval stands: sending, approved (with its receipt) or refused. */
export interface DecisionState {
  busy: boolean;
  approved: ApprovalReceipt | null;
  refused: (RefusedAttempt & { freshMinute: number | null }) | null;
}

/** Units a simulated competing order takes at a warehouse, for the conflict demo. */
export interface CompetingTake {
  warehouseId: string;
  skuId: string;
  units: number;
}

/** Approving, and testing a conflict first: shown under a possible plan. */
interface ApproveProps {
  status: "current" | "run-changed" | "expired";
  decision: DecisionState;
  runBusy: boolean;
  onApprove: (optionId: string, accepted: string[]) => void;
  onCompetingOrder: (take: CompetingTake) => void;
}

function ApproveBox(
  props: ApproveProps & {
    proposal: PlanProposal;
    option: RecoveryOption;
    s: NetworkSnapshot;
  },
) {
  const { option: o, s } = props;
  const [accepted, setAccepted] = useState<string[]>([]);
  if (props.proposal.penalties.length) {
    return (
      <p
        className="rounded-xl bg-amber-50 p-3 text-sm text-amber-800"
        data-testid="approve-what-if"
      >
        These plans were ranked with a what-if late penalty, so none of them can
        be approved. Go back to the contract penalties to approve one.
      </p>
    );
  }
  const take = stockTaken(o);
  const place = (id: string) =>
    s.locations.find((l) => l.id === id)?.name ?? id;
  const ready = o.approvals.every((a) => accepted.includes(a.orderId));
  const busy = props.decision.busy || props.runBusy;
  return (
    <div
      className="grid gap-3 rounded-2xl bg-ink p-5 text-sm text-white"
      data-testid="approve-bar"
    >
      {o.approvals.map((a) => (
        <label key={a.orderId} className="flex items-start gap-2">
          <input
            type="checkbox"
            className="mt-0.5"
            checked={accepted.includes(a.orderId)}
            onChange={(e) =>
              setAccepted(
                e.target.checked
                  ? [...accepted, a.orderId]
                  : accepted.filter((x) => x !== a.orderId),
              )
            }
            data-testid={`accept-${a.orderId}`}
          />
          <span>
            I accept that this order arrives {a.minutesLate} min late, and its
            late penalty.
          </span>
        </label>
      ))}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="min-h-12 cursor-pointer rounded-xl bg-white px-6 text-base font-bold text-ink disabled:cursor-not-allowed disabled:opacity-50"
          disabled={busy || !ready}
          onClick={() => props.onApprove(o.id, accepted)}
          data-testid="approve-plan"
        >
          {props.decision.busy ? "Approving…" : "Approve this plan"}
        </button>
        {take && (
          <button
            type="button"
            className="min-h-11 cursor-pointer rounded-xl border border-slate-500 px-4 text-sm text-white disabled:opacity-50"
            disabled={busy}
            onClick={() => props.onCompetingOrder(take)}
            data-testid="competing-order"
          >
            Test a conflict: another order takes {take.units} units at{" "}
            {place(take.warehouseId)}
          </button>
        )}
      </div>
      <p className="text-slate-300">
        Approving checks the plan again against the run as it is now, then saves
        its changes, a receipt and a log entry together. Stock is only set aside
        now; it moves when a truck loads or arrives.
        {props.status === "run-changed" &&
          " The run has changed since these plans were worked out, so the check may refuse it and offer fresh plans."}
        {props.status === "expired" &&
          " These plans have expired, so approving will be refused and fresh plans offered."}
      </p>
      {take && (
        <p className="text-slate-400">
          <span className="mr-1 rounded bg-amber-100 px-1.5 py-0.5 font-medium text-amber-800">
            Simulated
          </span>
          The conflict test books {take.units} units at{" "}
          {place(take.warehouseId)} for another customer outside this network,
          as if a second dispatcher got there first.
        </p>
      )}
    </div>
  );
}

const lateText = (minutes: number) =>
  minutes > 0 ? `${duration(minutes)} late` : "on time";

const costText = (o: RecoveryOption) =>
  `${money(o.totalPaise)}${o.partial ? " + unknown" : ""}`;

/**
 * The plan to show first: the earliest-arriving plan that keeps every
 * deadline, when there is one, else the engine's recommendation. Ranking
 * itself is unchanged; this only picks which row opens.
 */
export function firstToShow(c: OrderPlans["comparison"]): string | null {
  const onTime = c.options
    .filter((o) => o.feasible && o.arrivals.every((a) => a.minutesLate === 0))
    .sort(
      (a, b) =>
        Math.max(...a.arrivals.map((x) => x.eta)) -
        Math.max(...b.arrivals.map((x) => x.eta)),
    );
  return onTime[0]?.id ?? c.recommendedId ?? null;
}

/** What one plan would change: stops, arrivals, steps, stock, rupees. */
function PlanDetail(props: {
  proposal: PlanProposal;
  plans: OrderPlans;
  option: RecoveryOption;
  s: NetworkSnapshot;
  what: (orderId: string) => string;
  at: (minute: number) => string;
  approve: ApproveProps;
  map: ReactNode;
}) {
  const { proposal, plans, option: o, s, at } = props;
  const stops = plans.stops.find((x) => x.optionId === o.id)?.stops ?? [];
  const preview = plans.previews.find((p) => p.optionId === o.id);
  const stock = preview ? stockChanges(s, preview) : [];
  const saving = savingText(
    plans.againstBaseline.find((b) => b.optionId === o.id),
  );
  const worst = Math.max(0, ...o.arrivals.map((a) => a.minutesLate));
  return (
    <div className="grid min-w-0 gap-4" data-testid="plan-detail">
      <section className="min-w-0 rounded-2xl border border-line bg-white p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="font-display text-2xl font-semibold">{o.title}</h2>
            <p className="mt-1 text-xs text-slate-500 [overflow-wrap:anywhere]">
              Plan{" "}
              <code>
                {shortId(proposal.planId)}/{o.id}
              </code>{" "}
              · a preview: nothing changes until it is approved
            </p>
          </div>
          {o.feasible ? (
            <Badge tone={worst > 0 ? "bad" : "ok"}>
              {worst > 0
                ? `${duration(worst)} late`
                : `on time · arrives ${at(Math.max(...o.arrivals.map((a) => a.eta)))}`}
            </Badge>
          ) : (
            <Badge tone="bad">not possible</Badge>
          )}
        </div>
        <div className="mt-4 flex flex-wrap gap-5">
          <div className="min-w-0 flex-[1_1_360px]">{props.map}</div>
          <div className="min-w-0 flex-[1_1_260px] text-sm">
            <Label>What changes</Label>
            {stops.length ? (
              <ol
                className="mt-2 list-decimal space-y-1 pl-5"
                data-testid="plan-stops"
              >
                {stops.map((stop, i) => (
                  <li key={i}>{stopText(s, stop)}</li>
                ))}
              </ol>
            ) : (
              <p className="mt-2" data-testid="plan-stops">
                No stop changes: the truck keeps its planned roads and waits
                where the fog stops it.
              </p>
            )}
            <div className="mt-2 text-slate-700">
              <PlanSteps option={o} s={s} at={at} />
            </div>
            <Label className="mt-4">Arrivals</Label>
            <ul className="mt-2 space-y-1" data-testid="plan-arrivals">
              {o.arrivals.map((a) => (
                <li key={a.orderId}>
                  {props.what(a.orderId)}: {at(a.eta)},{" "}
                  <span
                    className={
                      a.minutesLate > 0 ? "text-rose-700" : "text-emerald-700"
                    }
                  >
                    {lateText(a.minutesLate)}
                  </span>{" "}
                  <span className="text-slate-500">
                    (planned {at(a.plannedEta)})
                  </span>
                </li>
              ))}
            </ul>
            {o.feasible && (
              <div data-testid="plan-stock">
                <Label className="mt-4">Stock at the end of the day</Label>
                {stock.length ? (
                  <ul className="mt-2 space-y-1">
                    {stock.map((t) => (
                      <li key={t}>{t}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="mt-2">No stock moves between warehouses.</p>
                )}
                {preview && (
                  <p className="mt-1 text-slate-500">
                    {preview.totalUnits.after} units in the network either way.
                  </p>
                )}
              </div>
            )}
          </div>
        </div>
        {o.approvals.map((a) => (
          <p
            key={a.orderId}
            className="mt-3 rounded-xl bg-amber-50 p-3 text-sm text-amber-800"
            data-testid="approval"
          >
            {a.message} Its late penalty, {money(a.penaltyPaise)}, is included
            in the extra cost.
          </p>
        ))}
        {o.rejections.map((r) => (
          <p
            key={r.message}
            className="mt-3 rounded-xl bg-rose-50 p-3 text-sm text-rose-800"
          >
            {r.message}
            {r.untilMinute !== undefined &&
              ` It reopens at ${at(r.untilMinute)}.`}
          </p>
        ))}
        {o.warnings.map((w) => (
          <p key={w} className="mt-3 text-sm text-amber-800">
            {w}
          </p>
        ))}
      </section>

      {o.feasible && (
        <section className="min-w-0 rounded-2xl border border-line bg-white p-5">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <Label>Extra cost, line by line</Label>
            <span className="text-xs text-slate-500">
              against the trip as planned, from the decision point on
            </span>
          </div>
          {o.costs.length ? (
            <ul className="mt-2" data-testid="plan-costs">
              {o.costs.map((l) => (
                <li
                  key={`${l.rateKey}-${l.label}`}
                  className="flex justify-between gap-4 border-t border-slate-100 py-2.5 text-sm"
                  title={lineText(l)}
                >
                  <span className="min-w-0">
                    {l.label}
                    {lineDetail(l) && (
                      <span className="block text-xs text-slate-500">
                        {lineDetail(l)}
                      </span>
                    )}
                  </span>
                  <span
                    className={`font-semibold whitespace-nowrap tabular-nums ${
                      l.amountPaise === null
                        ? "text-amber-700"
                        : l.amountPaise < 0
                          ? "text-emerald-700"
                          : ""
                    }`}
                  >
                    {l.amountPaise === null ? "unknown" : money(l.amountPaise)}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-2 text-sm" data-testid="plan-costs">
              No extra cost.
            </p>
          )}
          <p className="mt-1 flex justify-between gap-4 border-t-2 border-ink pt-3 text-base font-bold">
            <span>{o.partial ? "Total known" : "Total"}</span>
            <span className="tabular-nums">{costText(o)}</span>
          </p>
          {saving && <p className="mt-1 text-sm text-slate-600">{saving}.</p>}
        </section>
      )}

      {o.feasible && (
        <ApproveBox {...props.approve} proposal={proposal} option={o} s={s} />
      )}
    </div>
  );
}

/** One order's ranked plans as rows to pick from. */
function PlanRows(props: {
  plans: OrderPlans;
  selected: PlanSelection | null;
  onSelect: (sel: PlanSelection) => void;
  what: (orderId: string) => string;
  at: (minute: number) => string;
}) {
  const { plans, at } = props;
  const c = plans.comparison;
  const baseline = c.options.find((o) => o.id === plans.baselineId);
  return (
    <section
      className="grid min-w-0 gap-2.5"
      data-testid={`plans-${c.orderId}`}
    >
      <Label>Plans for the {props.what(c.orderId)}</Label>
      {plans.review && (
        <div
          className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-900"
          data-testid="dispatch-review"
        >
          <p className="font-semibold">{plans.review.message}</p>
          <ul className="mt-1 list-disc pl-5">
            {plans.review.constraints.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
        </div>
      )}
      <ol className="grid gap-2.5">
        {c.options.map((o) => {
          const picked =
            props.selected?.orderId === c.orderId &&
            props.selected.optionId === o.id;
          const best = o.id === c.recommendedId;
          const worst = Math.max(0, ...o.arrivals.map((a) => a.minutesLate));
          const eta = Math.max(...o.arrivals.map((a) => a.eta));
          return (
            <li
              key={o.id}
              data-testid={`plan-row-${o.strategy}`}
              data-option={o.id}
              data-recommended={best}
              data-feasible={o.feasible}
              data-selected={picked}
            >
              <button
                type="button"
                aria-pressed={picked}
                onClick={() =>
                  props.onSelect({ orderId: c.orderId, optionId: o.id })
                }
                className={`w-full cursor-pointer rounded-2xl p-4 text-left ${
                  picked
                    ? "border-2 border-emerald-600 bg-emerald-50"
                    : "border border-line bg-white hover:border-slate-300"
                } ${o.feasible ? "" : "opacity-70"}`}
              >
                <span className="flex items-start justify-between gap-2">
                  <span className="font-semibold">{o.title}</span>
                  <span className="flex flex-wrap justify-end gap-1">
                    {!o.feasible ? (
                      <Badge tone="bad">not possible</Badge>
                    ) : worst === 0 ? (
                      <Badge tone="ok">on time</Badge>
                    ) : null}
                    {best && (
                      <Badge tone="info">
                        {c.partial ? "best known cost" : "best cost"}
                      </Badge>
                    )}
                    {o.id === plans.baselineId && !best && (
                      <Badge tone="muted">baseline</Badge>
                    )}
                  </span>
                </span>
                {o.feasible ? (
                  <span
                    className="mt-2.5 grid grid-cols-3 gap-2 text-sm"
                    data-testid="plan-summary"
                  >
                    <span>
                      <span className="block text-[11px] text-slate-500">
                        Arrives
                      </span>
                      <span className="font-semibold">{at(eta)}</span>
                    </span>
                    <span>
                      <span className="block text-[11px] text-slate-500">
                        Late
                      </span>
                      <span
                        className={`font-semibold ${worst > 0 ? "text-rose-700" : "text-emerald-700"}`}
                      >
                        {worst > 0 ? duration(worst) : "0 min"}
                      </span>
                    </span>
                    <span>
                      <span className="block text-[11px] text-slate-500">
                        Extra cost
                      </span>
                      <span
                        className={`font-semibold ${o.totalPaise < 0 ? "text-emerald-700" : ""}`}
                      >
                        {costText(o)}
                      </span>
                    </span>
                  </span>
                ) : (
                  <span
                    className="mt-1.5 block text-sm text-slate-600"
                    data-testid="plan-summary"
                  >
                    {o.rejections[0]?.message ?? "Ruled out."}
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ol>
      {baseline ? (
        <p className="text-xs text-slate-600" data-testid="baseline">
          Savings are measured against waiting it out:{" "}
          {at(baseline.arrivals[0]!.eta)},{" "}
          {lateText(baseline.arrivals[0]!.minutesLate)}, {costText(baseline)}.
        </p>
      ) : (
        <p className="text-xs text-slate-600" data-testid="baseline">
          Waiting it out is not possible, so there is no baseline to measure
          savings against.
        </p>
      )}
      {c.partial && (
        <p className="text-xs text-amber-800" data-testid="partial">
          Some costs are unknown, so this comparison is partial: plans are
          ranked by their known costs, and no saving is claimed for a plan with
          unknown costs.
        </p>
      )}
      {plans.omitted > 0 && (
        <p className="text-xs text-slate-600">
          {plans.omitted} lower-ranked plan{plans.omitted === 1 ? "" : "s"} not
          shown.
        </p>
      )}
      {c.notOffered.length > 0 && (
        <ul
          className="grid gap-1 text-xs text-slate-600"
          data-testid="not-offered"
        >
          {c.notOffered.map((n) => (
            <li key={`${n.strategy}-${n.reason}`}>
              Not offered, {NOT_OFFERED_LABEL[n.strategy].toLowerCase()}:{" "}
              {n.reason}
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
 * ranked best first. Picking a row previews that plan on the map and shows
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
  decision: DecisionState;
  runBusy: boolean;
  onApprove: (optionId: string, accepted: string[]) => void;
  onCompetingOrder: (take: CompetingTake) => void;
  /** The map, drawn with the selected plan as a preview. */
  map: ReactNode;
  /** Where approved plans and their receipts are listed. */
  decisionsHref: string;
}) {
  const { s, state, at, decision } = props;
  const p = state.proposal;
  const status = p ? proposalStatus(p, props.stateVersion, Date.now()) : null;
  const approve: ApproveProps = {
    status: status ?? "current",
    decision,
    runBusy: props.runBusy,
    onApprove: props.onApprove,
    onCompetingOrder: props.onCompetingOrder,
  };
  const moved = p ? props.minute - Math.floor(p.minute) : 0;
  const order = p?.orders.find(
    (o) => o.comparison.orderId === props.selected?.orderId,
  );
  const option = order?.comparison.options.find(
    (o) => o.id === props.selected?.optionId,
  );
  const count = p?.orders.reduce((n, o) => n + o.comparison.options.length, 0);
  const compareButton = (
    <button
      type="button"
      className="inline-flex min-h-11 cursor-pointer items-center rounded-xl bg-ink px-5 text-sm font-semibold text-white disabled:opacity-50"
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
  );

  return (
    <div className="grid min-w-0 gap-4" data-testid="plan-compare">
      {decision.approved && (
        <div
          className="rounded-2xl border border-emerald-300 bg-emerald-50 p-4 text-sm text-emerald-900"
          data-testid="approval-done"
        >
          <p className="font-semibold">Approved: {decision.approved.title}.</p>
          <p className="mt-1 text-xs [overflow-wrap:anywhere]">
            Saved at {at(decision.approved.minute)} with receipt{" "}
            <code>{shortId(decision.approved.receiptId)}</code> by request{" "}
            <code>{decision.approved.requestId}</code>.{" "}
            <a href={props.decisionsHref}>See the receipt</a>
          </p>
        </div>
      )}
      {decision.refused && (
        <div
          role="alert"
          className="rounded-2xl border border-rose-300 bg-rose-50 p-4 text-sm text-rose-900"
          data-testid="approval-refused"
        >
          <p className="font-semibold">
            Not approved: {decision.refused.title}
          </p>
          <p className="mt-1 text-xs">{decision.refused.message}</p>
          {decision.refused.reasons.length > 0 && (
            <ul className="mt-1 list-disc pl-5 text-xs">
              {decision.refused.reasons.map((r) => (
                <li key={r.message}>{r.message}</li>
              ))}
            </ul>
          )}
          <p className="mt-1 text-xs [overflow-wrap:anywhere]">
            {decision.refused.freshMinute !== null
              ? `Fresh plans worked out at ${at(decision.refused.freshMinute)} are shown below. `
              : ""}
            Request <code>{decision.refused.requestId}</code>.
          </p>
        </div>
      )}

      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <Label>
            {p
              ? `Recovery plans · worked out at ${at(p.minute)}`
              : "Recovery plans"}
          </Label>
          <h1 className="font-display mt-1.5 text-3xl font-bold tracking-tight">
            {p && count
              ? `${count} way${count === 1 ? "" : "s"} to recover. Nothing changes until you approve.`
              : props.atRisk.length
                ? "Work out every way to recover."
                : "No order is at risk right now."}
          </h1>
        </div>
        {(p || props.atRisk.length > 0) && compareButton}
      </div>
      {state.error && (
        <p role="alert" className="text-sm text-rose-700">
          {state.error}
        </p>
      )}
      {p && status !== "current" && (
        <p className="text-sm text-amber-800" data-testid="plan-stale">
          {status === "run-changed"
            ? `The run has changed since (it is at state version ${props.stateVersion}). Compare again, or approve to have the plan checked against the run as it is now.`
            : "These plans have expired and can no longer be approved. Compare again."}
        </p>
      )}
      {p && status === "current" && moved >= 1 && (
        <p className="text-sm text-amber-800" data-testid="plan-moved">
          The clock has moved on {duration(moved)} since; the trucks are further
          along now. Compare again for plans from where they are.
        </p>
      )}

      {!p && (
        <section className="rounded-2xl border border-line bg-white p-6 text-sm text-slate-600">
          {props.atRisk.length
            ? "Plans are worked out on the server from the run as it stands now: waiting, other routes, another warehouse, a passing truck and a split order, each priced and timed."
            : "Add fog from the Fog screen, and any order it puts at risk can be recovered here."}
        </section>
      )}

      {p && !p.orders.length && (
        <p className="text-sm text-slate-700">
          No order was at risk at {at(p.minute)}, so there was nothing to
          recover.
        </p>
      )}

      {p && p.orders.length > 0 && (
        <div className="flex flex-wrap items-start gap-5">
          <div className="grid min-w-0 flex-[1_1_320px] gap-5 lg:max-w-[420px]">
            {p.orders.map((o) => (
              <PlanRows
                key={o.comparison.orderId}
                plans={o}
                selected={props.selected}
                onSelect={props.onSelect}
                what={props.what}
                at={at}
              />
            ))}
            <PenaltyWhatIf
              key={p.planId}
              s={s}
              orderIds={p.orders.map((o) => o.comparison.orderId)}
              current={p.penalties}
              busy={state.busy}
              what={props.what}
              onCompare={props.onCompare}
            />
            <details className="text-xs text-slate-700" data-testid="rank-note">
              <summary className="cursor-pointer text-slate-500 underline decoration-dotted">
                How plans are ranked
              </summary>
              <p className="mt-2">
                Every kind of plan is worked out from the same copy of the run:
                waiting, other routes, another warehouse, a passing truck and a
                split order. A plan that breaks a hard rule (a closed road, too
                little free stock, no free truck, another hard deadline missed,
                arriving after the day ends) is ruled out and its reasons are
                shown. The rest are ranked by how many priority orders they
                leave undelivered today, then by extra cost, then by total
                lateness, and finally by a fixed plan ID, so the same input
                always gives the same order. The first is the best of the plans
                evaluated here, not a guaranteed best. Lateness is priced by
                each order&apos;s late penalty. The page opens on the earliest
                plan that keeps every deadline, when there is one.
              </p>
            </details>
            <p
              className="text-xs text-slate-500 [overflow-wrap:anywhere]"
              data-testid="plan-meta"
            >
              Plan set <code>{shortId(p.planId)}</code> · state version{" "}
              {p.stateVersion} · valid until{" "}
              {new Date(p.expiresAt).toLocaleTimeString()} your time ·{" "}
              {p.evaluated} evaluated · request <code>{p.requestId}</code>
              {p.penalties.length > 0 && (
                <>
                  {" "}
                  <Badge tone="warn">What-if penalty</Badge>
                </>
              )}
            </p>
          </div>
          <div className="min-w-0 flex-[999_1_560px]">
            {order && option ? (
              <PlanDetail
                proposal={p}
                plans={order}
                option={option}
                s={s}
                what={props.what}
                at={at}
                approve={approve}
                map={props.map}
              />
            ) : (
              <section className="rounded-2xl border border-line bg-white p-6 text-sm text-slate-600">
                Pick a plan on the left to see it on the map and what it would
                change.
              </section>
            )}
          </div>
        </div>
      )}
      <HowCosts card={RECOVERY_CONTEXT.rates} s={s} />
    </div>
  );
}
