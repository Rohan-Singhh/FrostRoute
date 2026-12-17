import { useState, type ReactNode } from "react";
import type {
  NetworkSnapshot,
  OrderPlans,
  PenaltyOverride,
  RecoveryOption,
} from "../../../../packages/contracts/src/index";
import { RECOVERY_CONTEXT, duration, money } from "../costs";
import { CostBreakdown } from "../panels/CostBreakdown";
import { clockAt } from "../format";
import {
  firstToShow,
  type CompetingTake,
  type DecisionState,
  type PlanSelection,
  type PlansState,
} from "../panels/PlanCompare";
import { proposalStatus, stockTaken, stopText } from "../plans";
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
      return /repaired/.test(o.title)
        ? "Wait for the repair"
        : "Wait for the road to open";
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

const worst = (o: RecoveryOption) =>
  Math.max(0, ...o.arrivals.map((a) => a.minutesLate));
const lastEta = (o: RecoveryOption) =>
  Math.max(...o.arrivals.map((a) => a.eta));

/** The options to show: possible ones, the deadline-keeping first, then by rank. */
function ordered(c: OrderPlans["comparison"]): RecoveryOption[] {
  const first = firstToShow(c);
  return c.options
    .filter((o) => o.feasible)
    .sort((a, b) => Number(b.id === first) - Number(a.id === first));
}

function OptionCard(props: {
  s: NetworkSnapshot;
  o: RecoveryOption;
  picked: boolean;
  cheapest: boolean;
  at: (m: number) => string;
  onPick: () => void;
}) {
  const { o, picked } = props;
  const late = worst(o);
  return (
    <button
      type="button"
      aria-pressed={picked}
      onClick={props.onPick}
      className={`block w-full cursor-pointer rounded-2xl px-4.5 py-4 text-left ${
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
          <span className="block text-base font-bold">
            {plainTitle(props.s, o)}
          </span>
          <span className="mt-1 flex flex-wrap gap-1">
            {late === 0 && <Badge tone="ok">Meets the deadline</Badge>}
            {props.cheapest && <Badge tone="info">Lowest cost</Badge>}
          </span>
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
      <span className="mt-1 block pl-[38px] text-sm text-slate-600">
        {o.title}
      </span>
      <span className="mt-3 grid grid-cols-2 gap-3 pl-[38px]">
        <span>
          <span className="block text-[11px] text-slate-500">Arrives</span>
          <span className="font-display block text-2xl leading-tight font-bold">
            {props.at(lastEta(o)).replace(/ .*$/, "")}
          </span>
          <span
            className={`text-[13px] font-bold ${late ? "text-rose-700" : "text-emerald-700"}`}
          >
            {late ? `${duration(late)} late` : "✓ On time"}
          </span>
        </span>
        <span>
          <span className="block text-[11px] text-slate-500">Extra cost</span>
          <span className="font-display block text-2xl leading-tight font-bold">
            {money(o.totalPaise)}
          </span>
          <span className="text-sm text-slate-500">
            {o.partial
              ? "+ costs not priced yet"
              : o.totalPaise < 0
                ? "saves money"
                : "\u00a0"}
          </span>
        </span>
      </span>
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
  const [accepted, setAccepted] = useState<string[]>([]);
  const plans =
    p?.orders.find((o) => o.comparison.orderId === props.selected?.orderId) ??
    p?.orders[0];
  const c = plans?.comparison;
  const options = c ? ordered(c) : [];
  const ruledOut = c ? c.options.filter((o) => !o.feasible) : [];
  const option = c?.options.find((o) => o.id === props.selected?.optionId);
  const order = s.orders.find((o) => o.id === c?.orderId);
  const customer =
    s.locations.find((l) => l.id === order?.customerId)?.name ?? "The customer";
  const status = p ? proposalStatus(p, props.stateVersion, Date.now()) : null;
  const stops =
    plans?.stops.find((x) => x.optionId === option?.id)?.stops ?? [];
  const needs = option?.approvals ?? [];
  const ready = needs.every((a) => accepted.includes(a.orderId));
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
          <aside className="flex min-w-0 flex-[1_1_360px] flex-col gap-3 lg:max-w-[460px]">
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
                    decision.refused.message}{" "}
                  The options below are updated.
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
                <b className="text-ink">{hhmm(order.deadlineMinute)}</b>. Tap an
                option to see it on the map.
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
                  const first = firstToShow(o.comparison);
                  return (
                    <button
                      key={o.comparison.orderId}
                      type="button"
                      className={`min-h-10 cursor-pointer rounded-full px-4 text-sm ${
                        o.comparison.orderId === c?.orderId
                          ? "bg-ink text-white"
                          : "border border-slate-300 bg-white"
                      }`}
                      onClick={() =>
                        first &&
                        props.onSelect({
                          orderId: o.comparison.orderId,
                          optionId: first,
                        })
                      }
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
            {c &&
              options.slice(0, 3).map((o) => (
                <OptionCard
                  key={o.id}
                  s={s}
                  o={o}
                  picked={o.id === option?.id}
                  cheapest={o.id === c.recommendedId}
                  at={at}
                  onPick={() => {
                    setAccepted([]);
                    props.onSelect({ orderId: c.orderId, optionId: o.id });
                  }}
                />
              ))}
            {c && options.length > 3 && (
              <details className="text-sm">
                <summary className="cursor-pointer text-blue-700">
                  {options.length - 3} more option
                  {options.length - 3 === 1 ? "" : "s"}
                </summary>
                <div className="mt-2 grid gap-3">
                  {options.slice(3).map((o) => (
                    <OptionCard
                      key={o.id}
                      s={s}
                      o={o}
                      picked={o.id === option?.id}
                      cheapest={o.id === c.recommendedId}
                      at={at}
                      onPick={() =>
                        props.onSelect({ orderId: c.orderId, optionId: o.id })
                      }
                    />
                  ))}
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
              <section className="rounded-2xl border border-line bg-white p-5">
                <p className="text-xs font-bold tracking-wide text-slate-500 uppercase">
                  If you approve this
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
                <div
                  className="mt-5 border-t border-line pt-4"
                  data-testid="plan-costs"
                >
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
              </section>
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
                  · {money(option.totalPaise)}
                </span>
              </p>
              {needs.map((a) => (
                <label
                  key={a.orderId}
                  className="mt-1 flex items-start gap-2 text-sm"
                >
                  <input
                    type="checkbox"
                    className="mt-1"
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
          onClick={() => option && props.onApprove(option.id, accepted)}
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
