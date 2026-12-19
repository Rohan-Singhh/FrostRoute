import { Fragment, useState, type ReactNode } from "react";
import type {
  NetworkSnapshot,
  OrderPlans,
  PenaltyOverride,
  RecoveryOption,
} from "../../../../packages/contracts/src/index";
import { penalty } from "../../../../packages/engine/src/index";
import {
  RECOVERY_CONTEXT,
  duration,
  money,
  type PenaltyFor,
  versusWaiting,
  waitingNote,
  wholeRupees,
} from "../costs";
import { CostBreakdown } from "../panels/CostBreakdown";
import { clockAt } from "../format";
import type {
  CompetingTake,
  DecisionState,
  PlanSelection,
  PlansState,
} from "../panels/PlanCompare";
import {
  proposalStatus,
  stockTaken,
  stopText,
  waitWords,
  whyItWorks,
} from "../plans";
import { deadlineWhy, firstChoice, needsLateAcceptance } from "../policy";
import { ActionBar, Badge, bigButton } from "../ui";

const ICONS: Record<RecoveryOption["strategy"], ReactNode> = {
  wait: <path d="M12 7v5l3 2M12 21a9 9 0 1 1 0-18 9 9 0 0 1 0 18z" />,
  detour: <path d="M4 20c2-6 4-8 8-8s6-2 8-8M4 20h.01M20 4h.01" />,
  substitute: (
    <path d="M2 7h11v9H2zM13 10h4l4 3v3h-8zM6 19.5a1.8 1.8 0 1 0 0-.1M17 19.5a1.8 1.8 0 1 0 0-.1" />
  ),
  pickup: <path d="M3 12h7M14 12h7M10 8l4 4-4 4" />,
  split: <path d="M12 21V12M12 12L5 5M12 12l7-7M5 5v4M5 5h4M19 5v4M19 5h-4" />,
  rescue: (
    <path d="M2 8h10v8H2zM12 11h4l3 3v2h-7zM5 19.5a1.6 1.6 0 1 0 0-.1M16 19.5a1.6 1.6 0 1 0 0-.1M15 4l3 3-3 3M18 7h-6" />
  ),
  recover: <path d="M4 7h11l-3-3M15 7l-3 3M20 17H9l3 3M9 17l3-3" />,
};

const Icon = ({ strategy }: { strategy: RecoveryOption["strategy"] }) => (
  <svg
    width="26"
    height="26"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    {ICONS[strategy]}
  </svg>
);

/** "Send from Kanpur DC instead": the option in a dispatcher's words. */
export function plainTitle(s: NetworkSnapshot, o: RecoveryOption): string {
  const place = (id: string) =>
    s.locations.find((l) => l.id === id)?.name ?? id;
  const truck = (id: string) => s.vehicles.find((v) => v.id === id)?.name ?? id;
  switch (o.strategy) {
    case "wait":
      return waitWords(o.title);
    case "detour":
      return "Take another road";
    case "substitute":
      return o.substitution
        ? `Send from ${place(o.substitution.supply.warehouseId)} instead`
        : "Send from another warehouse";
    case "pickup":
      return "Hand over to a passing truck";
    case "split":
      return "Split between two warehouses";
    case "rescue":
      return o.rescue
        ? `Send ${truck(o.rescue.relief.vehicleId)} to collect the load and deliver it`
        : "Send a relief truck";
    case "recover":
      return o.rescue?.supply
        ? `Send from ${place(o.rescue.supply.warehouseId)}; ${truck(o.rescue.relief.vehicleId)} brings the stuck load back`
        : "Supply from another warehouse and bring the load back";
  }
}

/**
 * Why the selected plan can really be done, from the plan's own figures. A
 * late plan still "works", but only as what it uses, so it says that.
 */
function WhyThisWorks(props: { lines: string[]; late: boolean }) {
  return (
    <div
      className="-mt-1 rounded-2xl border border-emerald-200 bg-white px-4 py-2.5"
      data-testid="why-this-works"
    >
      <p className="text-xs font-bold tracking-wide text-emerald-800 uppercase">
        {props.late ? "What this plan uses" : "Why this works"}
      </p>
      <ul className="mt-1 grid gap-0.5 text-[13px] leading-snug text-slate-700">
        {props.lines.map((t) => (
          <li key={t} className="flex gap-2">
            <span className="text-emerald-600" aria-hidden="true">
              ✓
            </span>
            <span>{t}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Why the deadline cannot slip, kept apart from the contract's late fee. */
function DeadlineReason(props: {
  why: NonNullable<ReturnType<typeof deadlineWhy>>;
}) {
  return (
    <div
      className="rounded-2xl border border-line bg-white px-4 py-2.5 text-[13px] leading-snug"
      data-testid="deadline-reason"
    >
      <p className="text-slate-700">
        <b className="text-ink">{props.why.heading}</b> {props.why.reason}
      </p>
      {props.why.lateFee && (
        <p className="mt-1 text-slate-500" data-testid="late-fee">
          {props.why.lateFee}. Paying it does not excuse a late arrival.
        </p>
      )}
    </div>
  );
}

const worst = (o: RecoveryOption) =>
  Math.max(0, ...o.arrivals.map((a) => a.minutesLate));
const lastEta = (o: RecoveryOption) =>
  Math.max(...o.arrivals.map((a) => a.eta));

/** The options to show: possible ones, the policy's first choice first, then by rank. */
function ordered(
  c: OrderPlans["comparison"],
  first: string | null,
): RecoveryOption[] {
  return c.options
    .filter((o) => o.feasible)
    .sort((a, b) => Number(b.id === first) - Number(a.id === first));
}

/**
 * One plan, short: arrival, the deadline result, the extra cost against
 * waiting, and one line of what changes. The workings sit in the fold below.
 */
function OptionCard(props: {
  s: NetworkSnapshot;
  o: RecoveryOption;
  picked: boolean;
  /** The policy's badge when this is its first choice. */
  badge: string | null;
  /** The waiting plan, when it is possible: what every cost is set against. */
  wait: RecoveryOption | null;
  orderId: string;
  penaltyFor: PenaltyFor;
  at: (m: number) => string;
  onPick: () => void;
}) {
  const { o, picked } = props;
  const late = worst(o);
  const against =
    props.wait && o.id === props.wait.id
      ? waitingNote(o, props.orderId, props.penaltyFor)
      : versusWaiting(o, props.wait, props.orderId, props.penaltyFor);
  return (
    <button
      type="button"
      aria-pressed={picked}
      onClick={props.onPick}
      className={`block w-full cursor-pointer rounded-2xl px-4 py-3 text-left ${
        picked
          ? "border-[3px] border-emerald-600 bg-emerald-50"
          : "border border-line bg-white hover:border-slate-300"
      }`}
      data-testid={`plan-row-${o.strategy}`}
      data-option={o.id}
      data-selected={picked}
    >
      <span className="flex items-center gap-3">
        <span className={picked ? "text-emerald-600" : "text-slate-500"}>
          <Icon strategy={o.strategy} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-base leading-snug font-bold">
            {plainTitle(props.s, o)}
          </span>
          {props.badge && (
            <span className="mt-1 flex" data-testid="first-choice-badge">
              <Badge tone="ok">{props.badge}</Badge>
            </span>
          )}
        </span>
        <span
          className={`flex size-7 flex-none items-center justify-center rounded-full text-sm text-white ${
            picked ? "bg-emerald-600" : "border-2 border-slate-300"
          }`}
          aria-hidden="true"
        >
          {picked ? "✓" : ""}
        </span>
      </span>
      <span
        className="mt-1 line-clamp-2 pl-[38px] text-sm text-slate-600"
        title={o.title}
        data-testid="plan-change"
      >
        {o.title}
      </span>
      <span className="mt-2 flex items-end justify-between gap-3 pl-[38px]">
        <span className="min-w-0">
          <span className="block text-[11px] text-slate-500">Arrives</span>
          <span className="flex flex-wrap items-baseline gap-x-2">
            <span className="font-display text-xl leading-tight font-bold">
              {props.at(lastEta(o)).replace(/ .*$/, "")}
            </span>
            <span
              className={`text-[13px] font-bold ${late ? "text-rose-700" : "text-emerald-700"}`}
            >
              {late ? `${duration(late)} late` : "✓ Meets the deadline"}
            </span>
          </span>
        </span>
        <span className="flex-none text-right">
          <span className="block text-[11px] text-slate-500">Extra cost</span>
          <span
            className="font-display block text-xl leading-tight font-bold"
            data-testid="plan-extra-cost"
          >
            {wholeRupees(o.totalPaise)}
          </span>
        </span>
      </span>
      {o.partial && (
        <span className="block pl-[38px] text-[13px] text-amber-700">
          + costs not priced yet
        </span>
      )}
      {against && (
        <span
          className="mt-1.5 block pl-[38px] text-[13px] text-slate-600"
          data-testid="plan-vs-waiting"
        >
          {against}
        </span>
      )}
    </button>
  );
}

/**
 * Step 4: the options side by side, the picked one drawn on the map, and
 * one Approve button. Everything technical sits in the fold below.
 */
export function Fix(props: {
  s: NetworkSnapshot;
  clockStartLabel: string;
  stateVersion: number;
  minute: number;
  state: PlansState;
  selected: PlanSelection | null;
  onSelect: (sel: PlanSelection) => void;
  onCompare: (penalties: PenaltyOverride[]) => void;
  decision: DecisionState;
  runBusy: boolean;
  onApprove: (optionId: string, accepted: string[]) => void;
  onCompetingOrder: (take: CompetingTake) => void;
  onBack: () => void;
  /** The clock is stopped while the visitor chooses. */
  paused?: boolean;
  map: ReactNode;
  tech: (option: RecoveryOption | null) => ReactNode;
}) {
  const { s, state, decision } = props;
  const at = (m: number) => clockAt(m, props.clockStartLabel);
  const hhmm = (m: number) => at(m).replace(/ .*$/, "");
  const p = state.proposal;
  // Acceptances belong to the option (in this set of options) they were
  // ticked for, and are cleared whenever another option is picked.
  const [accepted, setAccepted] = useState<{
    planId: string;
    optionId: string;
    orderIds: string[];
    late: boolean;
  } | null>(null);
  const plans =
    p?.orders.find((o) => o.comparison.orderId === props.selected?.orderId) ??
    p?.orders[0];
  const c = plans?.comparison;
  const choice = c ? firstChoice(s, c, props.clockStartLabel) : null;
  const options = c ? ordered(c, choice?.optionId ?? null) : [];
  const ruledOut = c ? c.options.filter((o) => !o.feasible) : [];
  const option = c?.options.find((o) => o.id === props.selected?.optionId);
  const wait = c?.options.find((o) => o.id === plans?.baselineId) ?? null;
  const order = s.orders.find((o) => o.id === c?.orderId);
  const customer =
    s.locations.find((l) => l.id === order?.customerId)?.name ?? "The customer";
  // The whole late penalty for this order, at the rate these plans used.
  const perHour =
    p?.penalties.find((x) => x.orderId === order?.id)?.paisePerHour ??
    order?.latePenaltyPaisePerHour ??
    0;
  const penaltyFor: PenaltyFor = (late) =>
    penalty(RECOVERY_CONTEXT.rates, perHour, late);
  const status = p ? proposalStatus(p, props.stateVersion, Date.now()) : null;
  const stops =
    plans?.stops.find((x) => x.optionId === option?.id)?.stops ?? [];
  const mine =
    accepted?.optionId === option?.id && accepted?.planId === p?.planId
      ? accepted
      : null;
  const acceptedIds = mine?.orderIds ?? [];
  const needs = option?.approvals ?? [];
  const lateNeeded = !!(c && option && needsLateAcceptance(s, c, option));
  const lateOk = !lateNeeded || !!mine?.late;
  const ready = needs.every((a) => acceptedIds.includes(a.orderId)) && lateOk;
  const accept = (change: { orderIds?: string[]; late?: boolean }) =>
    option &&
    p &&
    setAccepted({
      planId: p.planId,
      optionId: option.id,
      orderIds: change.orderIds ?? acceptedIds,
      late: change.late ?? !!mine?.late,
    });
  const why = c ? deadlineWhy(s, c.orderId, props.clockStartLabel) : null;
  // Facts about the selected plan, from the run it was worked out on; not
  // shown once the run has moved on and the figures may no longer hold.
  const works =
    c && option && status !== "run-changed"
      ? whyItWorks(s, c.orderId, option, hhmm)
      : [];
  const card = (o: RecoveryOption) =>
    c && (
      <Fragment key={o.id}>
        <OptionCard
          s={s}
          o={o}
          picked={o.id === option?.id}
          badge={o.id === choice?.optionId ? choice.badge : null}
          wait={wait}
          orderId={c.orderId}
          penaltyFor={penaltyFor}
          at={at}
          onPick={() => {
            if (o.id !== option?.id) setAccepted(null);
            props.onSelect({ orderId: c.orderId, optionId: o.id });
          }}
        />
        {o.id === option?.id && works.length > 0 && (
          <WhyThisWorks lines={works} late={worst(o) > 0} />
        )}
      </Fragment>
    );
  const whatIf = (p?.penalties.length ?? 0) > 0;
  const busy = decision.busy || props.runBusy;

  return (
    <>
      <main className="mx-auto max-w-[1440px] px-4 pt-4 pb-10 sm:px-8">
        <div className="flex flex-wrap items-start gap-4">
          <div className="min-w-0 flex-[999_1_560px]">
            <p
              className="mb-2 text-sm text-slate-600"
              data-testid="map-showing"
            >
              {option ? (
                <>
                  Showing on the map:{" "}
                  <b className="text-emerald-700">{plainTitle(s, option)}</b>
                </>
              ) : (
                "Pick an option to see it on the map."
              )}
            </p>
            {props.map}
          </div>
          {/* On a narrow screen the choice comes first and the map follows. */}
          <aside className="flex min-w-0 flex-[1_1_360px] flex-col gap-3 max-[999px]:order-first lg:max-w-[460px]">
            <div className="flex items-center justify-between">
              <button
                type="button"
                onClick={props.onBack}
                className="min-h-11 cursor-pointer text-slate-600"
              >
                ← Back
              </button>
              {p && (
                <span className="text-sm text-slate-500">
                  {options.length} option{options.length === 1 ? "" : "s"}
                </span>
              )}
            </div>
            <h1 className="font-display text-3xl font-bold tracking-tight">
              How should we fix it?
            </h1>
            {decision.refused && (
              <div
                role="alert"
                className="rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900"
                data-testid="approval-refused"
              >
                <p className="font-semibold">
                  That option is no longer possible.
                </p>
                <p className="mt-1">
                  {decision.refused.reasons[0]?.message ??
                    decision.refused.message}
                </p>
                <p className="mt-2 font-semibold" data-testid="choose-again">
                  The options changed: choose again.
                </p>
              </div>
            )}
            {state.busy && !p && (
              <p className="rounded-2xl border border-line bg-white p-5 text-slate-600">
                Working out the options…
              </p>
            )}
            {state.error && (
              <p role="alert" className="text-sm text-rose-700">
                {state.error}
              </p>
            )}
            {p && !c && (
              <p className="rounded-2xl border border-line bg-white p-5 text-slate-600">
                Nothing is at risk any more, so there is nothing to fix.
              </p>
            )}
            {c && order && (
              <p className="text-slate-600">
                {customer} needs {order.quantity} cartons by{" "}
                <b className="text-ink">{hhmm(order.deadlineMinute)}</b>.
              </p>
            )}
            {c && props.paused && (
              <p
                className="-mt-2 flex items-center gap-2 text-sm text-slate-500"
                data-testid="clock-paused"
              >
                <span aria-hidden="true">⏸</span> The clock is paused while you
                choose. It runs again when you approve.
              </p>
            )}
            {choice &&
              (choice.noneOnTime ? (
                <div
                  role="alert"
                  className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-900"
                  data-testid="none-on-time"
                >
                  <p className="font-semibold" data-testid="policy-rule">
                    {choice.rule}
                  </p>
                  <p className="mt-1">
                    The late options are listed below. Approving one needs you
                    to accept the missed deadline.
                  </p>
                </div>
              ) : (
                <p
                  className="text-sm font-semibold text-slate-700"
                  data-testid="policy-rule"
                >
                  {choice.rule}
                </p>
              ))}
            {why && <DeadlineReason why={why} />}
            {p && p.orders.length > 1 && (
              <div className="flex flex-wrap gap-2">
                {p.orders.map((o) => {
                  const name =
                    s.locations.find(
                      (l) =>
                        l.id ===
                        s.orders.find((x) => x.id === o.comparison.orderId)
                          ?.customerId,
                    )?.name ?? o.comparison.orderId;
                  const first = firstChoice(
                    s,
                    o.comparison,
                    props.clockStartLabel,
                  ).optionId;
                  return (
                    <button
                      key={o.comparison.orderId}
                      type="button"
                      className={`min-h-10 cursor-pointer rounded-full px-4 text-sm ${
                        o.comparison.orderId === c?.orderId
                          ? "bg-ink text-white"
                          : "border border-slate-300 bg-white"
                      }`}
                      onClick={() => {
                        setAccepted(null);
                        // No first choice (every plan late): open the order
                        // with nothing picked, so dispatch chooses.
                        props.onSelect({
                          orderId: o.comparison.orderId,
                          optionId: first ?? "",
                        });
                      }}
                    >
                      {name}
                    </button>
                  );
                })}
              </div>
            )}
            {c && plans?.review && (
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
            {c && options.slice(0, 3).map(card)}
            {c && options.length > 3 && (
              <details className="text-sm">
                <summary className="cursor-pointer text-blue-700">
                  {options.length - 3} more option
                  {options.length - 3 === 1 ? "" : "s"}
                </summary>
                <div className="mt-2 grid gap-3">
                  {options.slice(3).map(card)}
                </div>
              </details>
            )}
            {ruledOut.length > 0 && (
              <p className="text-sm text-slate-500" data-testid="not-offered">
                {ruledOut.length} more option
                {ruledOut.length === 1 ? " was" : "s were"} checked but{" "}
                {ruledOut.length === 1 ? "isn't" : "aren't"} possible:{" "}
                {[...new Set(ruledOut.map((o) => o.rejections[0]?.message))]
                  .filter(Boolean)
                  .join(" ")}
              </p>
            )}
            {option && (
              <details
                className="rounded-2xl border border-line bg-white p-4"
                data-testid="plan-costs"
              >
                <summary className="cursor-pointer font-semibold text-blue-700">
                  View calculation and sources
                </summary>
                <p className="mt-3 text-xs font-bold tracking-wide text-slate-500 uppercase">
                  If you approve this plan
                </p>
                <ol
                  className="mt-3 grid gap-2.5 text-[15px]"
                  data-testid="plan-stops"
                >
                  {(stops.length
                    ? stops.map((stop) => stopText(s, stop))
                    : [
                        `${option.title}. ${customer} gets its order at ${hhmm(lastEta(option))}.`,
                      ]
                  ).map((t, i) => (
                    <li key={t} className="flex gap-3">
                      <span className="flex size-6 flex-none items-center justify-center rounded-full bg-ink text-sm font-bold text-white">
                        {i + 1}
                      </span>
                      <span>{t}</span>
                    </li>
                  ))}
                </ol>
                <div className="mt-5 border-t border-line pt-4">
                  <p className="text-xs font-bold tracking-wide text-slate-500 uppercase">
                    How {money(option.totalPaise)} is worked out
                  </p>
                  <CostBreakdown
                    lines={option.costs}
                    totalPaise={option.totalPaise}
                    partial={option.partial}
                    card={RECOVERY_CONTEXT.rates}
                    s={s}
                  />
                </div>
              </details>
            )}
            {p && status !== "current" && (
              <p className="text-sm text-amber-800" data-testid="plan-stale">
                {status === "run-changed"
                  ? "Things have changed since these options were worked out."
                  : "These options have expired."}{" "}
                <button
                  type="button"
                  className="cursor-pointer underline"
                  onClick={() => props.onCompare([])}
                >
                  Work them out again
                </button>
              </p>
            )}
          </aside>
        </div>
        {props.tech(option ?? null)}
      </main>
      <ActionBar testId="approve-bar">
        <div className="min-w-0">
          {option ? (
            <>
              <p className="text-sm text-slate-500">Your choice</p>
              <p className="text-base font-bold">
                {plainTitle(s, option)}{" "}
                <span className="font-medium text-slate-600">
                  · arrives {hhmm(lastEta(option))} ·{" "}
                  {worst(option)
                    ? `${duration(worst(option))} late`
                    : "on time"}{" "}
                  · {wholeRupees(option.totalPaise)}
                </span>
              </p>
              {lateNeeded && order && (
                <label className="mt-1 flex items-start gap-2 text-sm font-semibold text-rose-800">
                  <input
                    type="checkbox"
                    className="mt-1"
                    checked={!!mine?.late}
                    onChange={(e) => accept({ late: e.target.checked })}
                    data-testid="accept-late"
                  />
                  <span>
                    I accept missing the {hhmm(order.deadlineMinute)} deadline
                  </span>
                </label>
              )}
              {needs.map((a) => (
                <label
                  key={a.orderId}
                  className="mt-1 flex items-start gap-2 text-sm"
                >
                  <input
                    type="checkbox"
                    className="mt-1"
                    checked={acceptedIds.includes(a.orderId)}
                    onChange={(e) =>
                      accept({
                        orderIds: e.target.checked
                          ? [...acceptedIds, a.orderId]
                          : acceptedIds.filter((x) => x !== a.orderId),
                      })
                    }
                    data-testid={`accept-${a.orderId}`}
                  />
                  <span>
                    I accept that this makes another delivery {a.minutesLate}{" "}
                    min late.
                  </span>
                </label>
              ))}
              {whatIf && (
                <p
                  className="text-sm text-amber-700"
                  data-testid="approve-what-if"
                >
                  These options use a what-if penalty, so they can&apos;t be
                  approved. Work them out again first.
                </p>
              )}
            </>
          ) : (
            <p className="text-slate-600">Pick an option to approve it.</p>
          )}
        </div>
        <button
          type="button"
          className={bigButton("green")}
          disabled={!option || busy || !ready || whatIf}
          onClick={() => option && props.onApprove(option.id, acceptedIds)}
          data-testid="approve-plan"
        >
          {decision.busy ? "Approving…" : "Approve this plan →"}
        </button>
      </ActionBar>
    </>
  );
}

/** For the technical fold: the stock a plan would take, for the safety-check demo. */
export const conflictFor = (o: RecoveryOption | null) =>
  o ? stockTaken(o) : null;
