import type { ReactNode } from "react";
import type {
  NetworkSnapshot,
  RunView,
} from "../../../../packages/contracts/src/index";
import type { OrderImpact } from "../../../../packages/engine/src/index";
import {
  RECOVERY_CONTEXT,
  dayCostWords,
  deadlineWords,
  delayWords,
  duration,
  extraCostWords,
  money,
  orderPenalty,
  otherDeliveries,
  otherDeliveriesWords,
  toRupees,
  wholeRupees,
} from "../costs";
import { CostBreakdown } from "../panels/CostBreakdown";
import { loadCosts, loadDelayCosts } from "../runStore";
import { clockAt } from "../format";
import { journey, oncePerTruck, tripNow, type Journey } from "../places";
import { shortId, waitWords } from "../plans";
import { dayOutcome, orderStatuses, type OrderStatus } from "../status";
import { statusText } from "../story";
import { ActionBar, Badge, TechDetails, TripReadout, bigButton } from "../ui";
import { TruckChip } from "./Live";

interface FeedRow {
  key: string;
  minute: number;
  text: string;
  truck: string | null;
  /** The step that completes the order. */
  final: boolean;
}

const truckNo = (name: string) => name.replace(/\D/g, "") || "•";

function Feed(props: {
  rows: FeedRow[];
  minute: number;
  hhmm: (m: number) => string;
}) {
  const { rows, minute } = props;
  const nowAt = rows.findIndex((r) => r.minute > minute);
  const done = nowAt < 0 ? rows.length : nowAt;
  const item = (r: FeedRow, i: number) => {
    const past = i < done;
    return (
      <li
        key={r.key}
        className="flex gap-3"
        data-testid="feed-row"
        data-done={past}
      >
        <span className="flex flex-col items-center">
          <span
            className={`mt-1 flex size-5 flex-none items-center justify-center rounded-full text-[11px] text-white ${
              past
                ? "bg-emerald-600"
                : r.final
                  ? "border-[3px] border-emerald-600 bg-white"
                  : "border-[3px] border-slate-300 bg-white"
            }`}
            aria-hidden="true"
          >
            {past ? "✓" : ""}
          </span>
          {i < rows.length - 1 && (
            <span
              className={`mt-1 w-0.5 flex-1 ${past ? "bg-emerald-600" : "bg-line"}`}
            />
          )}
        </span>
        <span
          className={`flex-1 pb-4 ${past || r.final ? "text-ink" : "text-slate-500"} ${r.final ? "font-semibold" : ""}`}
        >
          <span className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-semibold text-slate-500 tabular-nums">
              {props.hhmm(r.minute)}
            </span>
            {r.truck && (
              <TruckChip
                n={truckNo(r.truck)}
                colour={past ? "bg-blue-600" : "bg-slate-400"}
              />
            )}
          </span>
          <span className="mt-0.5 block text-base">{r.text}</span>
        </span>
      </li>
    );
  };
  return (
    <ol data-testid="next-steps">
      {rows.slice(0, done).map(item)}
      {done < rows.length && (
        <li className="flex gap-3 pb-4" data-testid="feed-now">
          <span className="flex w-5 flex-none justify-center">
            <span className="relative mt-1.5 flex size-3">
              <span className="absolute inline-flex size-full animate-ping rounded-full bg-blue-500 opacity-60" />
              <span className="relative inline-flex size-3 rounded-full bg-blue-600" />
            </span>
          </span>
          <span className="text-sm font-bold text-blue-700">
            Now {props.hhmm(minute)}
          </span>
        </li>
      )}
      {rows.slice(done).map((r, i) => item(r, i + done))}
    </ol>
  );
}

/** The approved plan's price, line by line, as the visitor saw it. */
function ApprovedCosts(props: {
  receiptId: string;
  totalPaise: number;
  proposedPaise: number;
  live: NetworkSnapshot;
}) {
  const saved = loadCosts(props.receiptId);
  const repriced = props.totalPaise !== props.proposedPaise;
  return (
    <details
      className="mt-3 border-t border-line pt-3"
      data-testid="approved-costs"
    >
      <summary className="cursor-pointer font-semibold text-ink">
        How {money(props.totalPaise)} was worked out
      </summary>
      <div className="mt-2">
        {repriced && (
          <p className="mb-2 text-sm text-amber-800">
            Checked again at approval: {money(props.proposedPaise)} when
            proposed, {money(props.totalPaise)} when approved.
          </p>
        )}
        {saved && !repriced ? (
          <CostBreakdown
            lines={saved.lines}
            totalPaise={saved.totalPaise}
            partial={saved.partial}
            card={RECOVERY_CONTEXT.rates}
            s={props.live}
            testId="approved-cost-breakdown"
          />
        ) : (
          <p className="text-sm text-slate-600">
            The line-by-line breakdown is shown on the plan before it is
            approved, and kept in the browser that approved it.
          </p>
        )}
      </div>
    </details>
  );
}

/** First letter up: "No extra cost", "Not affected". */
const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** One step of an order's comparison: a label, a figure and a short note. */
function Step(props: {
  label: string;
  value: string;
  note?: string;
  tone?: "ok" | "bad";
  testId?: string;
  last?: boolean;
}) {
  const noteColour =
    props.tone === "bad"
      ? "text-rose-700"
      : props.tone === "ok"
        ? "text-emerald-700"
        : "text-slate-600";
  return (
    <li
      className="relative min-w-0 rounded-lg bg-slate-50 px-3 py-2"
      data-testid={props.testId}
    >
      <span className="block text-xs font-bold tracking-wide text-slate-500 uppercase">
        {props.label}
      </span>
      <span className="mt-0.5 block">
        <b className="block text-ink">{props.value}</b>
        {props.note && (
          <span className={`block text-sm ${noteColour}`}>{props.note}</span>
        )}
      </span>
      {!props.last && (
        <span
          className="absolute top-1/2 -right-4 hidden -translate-y-1/2 text-slate-400 sm:block"
          aria-hidden="true"
        >
          →
        </span>
      )}
    </li>
  );
}

/**
 * How the day ended, honestly: one headline from the day's outcome, then per
 * order one compact comparison. For an order a plan recovered: what waiting
 * would have given → what the plan gave and its deadline result → its extra
 * cost → what it did to the other deliveries. For any other order: what
 * happened, and what a delay cost.
 */
function DayResult(props: {
  run: RunView;
  statuses: OrderStatus[];
  headline: string;
  missed: number;
  extraCostPaise: number;
  customer: (orderId: string) => string;
  hhmm: (m: number) => string;
}) {
  const { run, hhmm } = props;
  const good = props.missed === 0;
  const receiptsFor = (orderId: string) =>
    run.receipts.filter((r) => r.orderIds.includes(orderId));
  const saved = loadDelayCosts(run.runId);
  // What a late order with no recovery plan cost: the waiting plan's whole
  // cost when it was worked out on continuing, else the late penalty alone.
  const delayOf = (o: OrderStatus) => {
    if (receiptsFor(o.orderId).length || o.state !== "delivered-late") {
      return null;
    }
    const kept = saved.find((c) => c.orderId === o.orderId);
    const late = orderPenalty(run.snapshot, o.orderId, o.minutesLate);
    return kept && kept.penaltyPaise === late
      ? kept
      : { orderId: o.orderId, totalPaise: late, penaltyPaise: late };
  };
  const recoveryPaise = props.extraCostPaise;
  const delayPaise = props.statuses.reduce(
    (n, o) => n + (delayOf(o)?.totalPaise ?? 0),
    0,
  );
  // Orders a plan changed without recovering them, by the whole day's plans.
  const movedByPlans = otherDeliveries(run.receipts);
  return (
    <section
      className={`rounded-2xl border p-6 ${good ? "border-emerald-300 bg-emerald-50" : "border-rose-300 bg-rose-50"}`}
      data-testid="day-result"
    >
      <p
        className={`text-xs font-bold tracking-wide uppercase ${good ? "text-emerald-800" : "text-rose-800"}`}
      >
        The day&apos;s result
      </p>
      <h1
        className="font-display mt-2 text-3xl leading-tight font-bold tracking-tight sm:text-[40px]"
        data-testid="day-headline"
      >
        {props.headline}
      </h1>
      <p className="mt-1 text-slate-600" data-testid="day-cost">
        {dayCostWords(recoveryPaise, delayPaise)}
      </p>
      <ul className="mt-4 grid gap-3">
        {props.statuses.map((o) => {
          const mine = receiptsFor(o.orderId);
          const cost = mine.reduce((n, r) => n + r.totalPaise, 0);
          const partial = mine.some((r) => r.partial);
          const latest = mine[mine.length - 1];
          const waiting = latest
            ? loadCosts(latest.receiptId)?.waiting?.find(
                (w) => w.orderId === o.orderId,
              )
            : undefined;
          const done =
            o.state === "delivered-on-time" || o.state === "delivered-late";
          const delay = delayOf(o);
          const moved = movedByPlans.find((m) => m.orderId === o.orderId);
          return (
            <li
              key={o.orderId}
              className="rounded-xl border border-white/60 bg-white/80 p-4"
              data-testid={`result-${o.orderId}`}
              data-state={o.state}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <b className="text-ink">{props.customer(o.orderId)}</b>
                <Badge tone={o.tone}>{statusText(o)}</Badge>
              </div>
              {mine.length > 0 ? (
                <ol
                  className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4 sm:gap-8"
                  data-testid={`compare-${o.orderId}`}
                  data-recovered="true"
                >
                  <Step
                    label="Without recovery"
                    value={waiting ? hhmm(waiting.eta) : "Not known here"}
                    note={
                      waiting
                        ? waiting.minutesLate > 0
                          ? `${duration(waiting.minutesLate)} late`
                          : "on time"
                        : "saved only in the browser that approved"
                    }
                    tone={
                      waiting
                        ? waiting.minutesLate > 0
                          ? "bad"
                          : "ok"
                        : undefined
                    }
                    testId={waiting ? "without-recovery" : undefined}
                  />
                  <Step
                    label="With the approved plan"
                    value={
                      done
                        ? hhmm(o.eta)
                        : o.state === "not-delivered"
                          ? "Not delivered"
                          : `Arrives ${hhmm(o.eta)}`
                    }
                    note={
                      done
                        ? deadlineWords(
                            {
                              delivered: true,
                              minutesLate: o.minutesLate,
                              deadlineMinute: o.deadlineMinute,
                            },
                            hhmm,
                          )
                        : o.state === "not-delivered"
                          ? `missed ${hhmm(o.deadlineMinute)}`
                          : `deadline ${hhmm(o.deadlineMinute)}`
                    }
                    tone={
                      done && o.minutesLate === 0
                        ? "ok"
                        : done || o.state === "not-delivered"
                          ? "bad"
                          : undefined
                    }
                    testId="with-recovery"
                  />
                  <Step
                    label="Extra cost"
                    value={
                      toRupees(cost) > 0
                        ? wholeRupees(cost)
                        : sentence(extraCostWords(cost))
                    }
                    note={partial ? "+ costs not priced yet" : undefined}
                    testId="recovery-cost"
                  />
                  <Step
                    label="Other deliveries"
                    value={sentence(
                      otherDeliveriesWords(
                        otherDeliveries(mine),
                        props.customer,
                        hhmm,
                      ),
                    )}
                    testId="other-deliveries"
                    last
                  />
                </ol>
              ) : (
                <p
                  className="mt-1 text-sm text-slate-600"
                  data-testid={`compare-${o.orderId}`}
                  data-recovered="false"
                >
                  {done
                    ? `Arrived ${hhmm(o.eta)} · ${deadlineWords(
                        {
                          delivered: true,
                          minutesLate: o.minutesLate,
                          deadlineMinute: o.deadlineMinute,
                        },
                        hhmm,
                      )}`
                    : o.state === "not-delivered"
                      ? `Not delivered today · deadline ${hhmm(o.deadlineMinute)}`
                      : `Arrives ${hhmm(o.eta)} · deadline ${hhmm(o.deadlineMinute)}`}{" "}
                  · {delay ? delayWords(delay) : extraCostWords(cost)}
                  {moved
                    ? ` · another order's plan made it ${duration(moved.after - moved.before)} ${moved.after > moved.before ? "later" : "earlier"}`
                    : ""}
                </p>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/**
 * Step 5: the approved plan, live. The clock runs until the recovered order
 * is delivered, so the trucks move on the map and each step of the plan is
 * ticked off as it happens; then the day's result is shown. The receipt and
 * the logs are in the technical fold.
 */
export function Decisions(props: {
  run: RunView;
  live: NetworkSnapshot;
  impacts: OrderImpact[];
  minute: number;
  /** The clock is moving now (not paused, not stopped at its stop). */
  moving: boolean;
  busy: boolean;
  /** Play to the next stop. */
  onPlay: () => void;
  /** Play the rest of the day, with no stop. */
  onContinueDay: () => void;
  /** Back to the paused decision, with the same events; null when not possible. */
  onReplay: (() => void) | null;
  /** Another order is still at risk: go and fix it. */
  onFixNext: (() => void) | null;
  onStartOver: () => void;
  map: ReactNode;
  log: ReactNode;
}) {
  const { run, live, minute, moving } = props;
  const at = (m: number) => clockAt(m, run.clockStartLabel);
  const hhmm = (m: number) => at(m).replace(/ .*$/, "");
  const r = run.receipts[run.receipts.length - 1];
  const place = (id: string) =>
    live.locations.find((l) => l.id === id)?.name ?? id;
  const customer = (orderId: string) =>
    place(live.orders.find((o) => o.id === orderId)?.customerId ?? "");

  // Stock the plan set aside for the order, in plain words.
  const setAside = (r?.stock ?? [])
    .map((row) => ({
      warehouseId: row.warehouseId,
      units: row.after.reserved - row.before.reserved,
    }))
    .filter((x) => x.units > 0);
  const chosen = !r
    ? ""
    : r.strategy === "wait"
      ? waitWords(r.title)
      : r.strategy === "detour"
        ? "Take another road"
        : r.strategy === "pickup"
          ? "Hand over to a passing truck"
          : r.strategy === "split"
            ? "Split between two warehouses"
            : r.strategy === "rescue"
              ? "Send a relief truck to collect the load and deliver it"
              : r.strategy === "recover"
                ? `Send from ${setAside[0] ? place(setAside[0].warehouseId) : "another warehouse"}; a relief truck brings the stuck load back`
                : setAside.length === 1
                  ? `Send from ${place(setAside[0]!.warehouseId)} instead`
                  : "Send from another warehouse";

  // The trips that carry out the plan: those delivering its orders first,
  // then any load moved to storage.
  const orderIds = r?.orderIds ?? props.impacts.map((i) => i.orderId);
  const ids = new Set([
    ...live.shipments
      .filter((x) => x.orderId && orderIds.includes(x.orderId))
      .map((x) => x.id),
    ...(r?.shipmentIds ?? []),
  ]);
  const trips = [...ids]
    .map((id) => journey(live, id))
    .filter((j): j is Journey => j !== null)
    .sort((a, b) => Number(b.delivers) - Number(a.delivers));
  const since = r?.minute ?? 0;

  const rows: FeedRow[] = [];
  if (r) {
    rows.push({
      key: "approved",
      minute: r.minute,
      text:
        `You approved: ${chosen}.` +
        setAside
          .map(
            (x) => ` ${x.units} cartons set aside at ${place(x.warehouseId)}.`,
          )
          .join(""),
      truck: null,
      final: false,
    });
  }
  for (const j of trips) {
    j.steps.forEach((step, i) => {
      // Steps already behind the truck when the plan was approved are history.
      if (r && step.minute < since && i < j.steps.length - 1) return;
      rows.push({
        key: `${j.shipmentId}-${i}`,
        minute: step.minute,
        text: step.text,
        truck: j.truck,
        final: j.delivers && i === j.steps.length - 1,
      });
    });
  }
  rows.sort((a, b) => a.minute - b.minute || Number(a.final) - Number(b.final));
  // A truck carrying a handed-over load as well as its own shows each step once.
  const feed = oncePerTruck(rows);

  const mine = props.impacts.filter((i) => orderIds.includes(i.orderId));
  const main = mine[0];
  const eta = main ? main.revisedEta : 0;
  const late = main ? main.minutesLate : 0;
  const delivered = mine.length > 0 && mine.every((i) => i.delivered);
  const allDelivered =
    props.impacts.length > 0 && props.impacts.every((i) => i.delivered);
  const start = Math.min(since, eta);
  const progress =
    delivered || eta <= start
      ? 1
      : Math.min(1, Math.max(0, (minute - start) / (eta - start)));
  const lateText = late ? `${duration(late)} late` : "on time";
  const statuses = orderStatuses(run, live, props.impacts, minute);
  const outcome = dayOutcome(run, live, props.impacts, minute);
  const bad = outcome.missed.length + outcome.undelivered.length;
  const tone = delivered ? (late ? "amber" : "green") : "blue";
  const TONE = {
    amber: ["border-amber-300 bg-amber-50", "text-amber-800", "bg-amber-500"],
    green: [
      "border-emerald-300 bg-emerald-50",
      "text-emerald-800",
      "bg-emerald-600",
    ],
    blue: ["border-blue-200 bg-blue-50", "text-blue-800", "bg-blue-600"],
  }[tone];

  return (
    <>
      <main className="mx-auto max-w-[1440px] px-4 pt-6 pb-10 sm:px-8">
        {outcome.finished && (
          <div className="mb-5">
            <DayResult
              run={run}
              statuses={statuses}
              headline={outcome.headline}
              missed={bad}
              extraCostPaise={outcome.extraCostPaise}
              customer={customer}
              hhmm={hhmm}
            />
          </div>
        )}
        {(r || !outcome.finished) && (
          <section
            className={`rounded-2xl border p-6 ${TONE[0]}`}
            data-testid="track-banner"
            data-delivered={delivered}
          >
            <p
              className={`flex items-center gap-2 text-xs font-bold tracking-wide uppercase ${TONE[1]}`}
            >
              {delivered ? (
                "✓ Delivered"
              ) : (
                <>
                  <span className="relative flex size-2.5">
                    <span className="absolute inline-flex size-full animate-ping rounded-full bg-blue-500 opacity-60" />
                    <span className="relative inline-flex size-2.5 rounded-full bg-blue-600" />
                  </span>
                  {r ? "Plan approved · on its way" : "On its way"}
                </>
              )}
            </p>
            <h1
              className="font-display mt-2 text-3xl leading-tight font-bold tracking-tight sm:text-[40px]"
              data-testid="latest-approval"
            >
              {!main
                ? allDelivered
                  ? "Every delivery arrived."
                  : "No fix approved yet."
                : delivered
                  ? `${customer(main.orderId)} got its order at ${hhmm(eta)}, ${lateText}.`
                  : `${customer(main.orderId)} gets its order at ${hhmm(eta)}, ${lateText}.`}
            </h1>
            {r && (
              <p className="mt-2 text-slate-600">
                You chose <b className="text-ink">{chosen}</b> ·{" "}
                {extraCostWords(r.totalPaise)}
                {r.partial ? " + costs not priced yet" : ""}
              </p>
            )}
            {main && (
              <div className="mt-5" data-testid="track-progress">
                <div className="h-3 overflow-hidden rounded-full bg-white/80">
                  <div
                    className={`h-full rounded-full transition-[width] duration-700 ${TONE[2]}`}
                    style={{ width: `${Math.round(progress * 100)}%` }}
                  />
                </div>
                <div className="mt-1.5 flex flex-wrap justify-between gap-x-4 text-sm text-slate-600">
                  <span>{r ? `Approved ${hhmm(r.minute)}` : hhmm(start)}</span>
                  <span className="font-semibold text-ink" data-testid="to-go">
                    {delivered
                      ? "Arrived"
                      : `${duration(Math.max(0, eta - Math.floor(minute)))} to go`}
                  </span>
                  <span>
                    Arrives {hhmm(eta)} · deadline {hhmm(main.deadlineMinute)}
                  </span>
                </div>
              </div>
            )}
          </section>
        )}

        {props.onFixNext && (
          <p
            className="mt-4 rounded-2xl border border-rose-300 bg-rose-50 p-4 text-rose-800"
            data-testid="still-at-risk"
          >
            Something new puts a delivery at risk. Choose a fix.
          </p>
        )}

        {trips.length > 0 && (
          <div
            className="mt-5 grid grid-cols-[repeat(auto-fit,minmax(min(300px,100%),1fr))] gap-3"
            data-testid="trips"
          >
            {trips.map((j) => {
              const now = tripNow(live, j.shipmentId, minute);
              return (
                <section
                  key={j.shipmentId}
                  className="rounded-2xl border border-line bg-white p-4"
                >
                  <p className="flex items-center gap-2 text-sm text-slate-600">
                    <TruckChip n={truckNo(j.truck)} colour="bg-blue-600" />
                    <b className="text-ink">{j.truck}</b>
                    <span className="truncate">{j.route}</span>
                  </p>
                  {now && (
                    <div className="mt-2">
                      <TripReadout trip={now} hhmm={hhmm} />
                    </div>
                  )}
                  <p className="mt-1 text-sm text-slate-500">
                    {j.role} · arrives {hhmm(j.arriveMinute)}
                  </p>
                </section>
              );
            })}
          </div>
        )}

        <div className="mt-5 grid gap-5 lg:grid-cols-[minmax(0,1fr)_420px]">
          <div className="order-2 lg:order-1">{props.map}</div>
          <section className="order-1 rounded-2xl border border-line bg-white p-5 lg:order-2">
            <p className="mb-4 text-xs font-bold tracking-wide text-slate-500 uppercase">
              {delivered ? "What happened" : "Live, step by step"}
            </p>
            <Feed rows={feed} minute={minute} hhmm={hhmm} />
            {r && (
              <ApprovedCosts
                receiptId={r.receiptId}
                totalPaise={r.totalPaise}
                proposedPaise={r.proposedTotalPaise}
                live={live}
              />
            )}
            {r && (
              <p className="mt-2 text-sm text-slate-500">
                Saved with receipt {shortId(r.receiptId)}. Safe to retry: it is
                never applied twice.
              </p>
            )}
          </section>
        </div>
        <TechDetails>{props.log}</TechDetails>
      </main>
      <ActionBar>
        <p className="text-base" data-testid="track-status">
          {outcome.finished ? (
            <b>
              {outcome.headline}.
              {moving ? (
                <span className="font-normal text-slate-600">
                  {" "}
                  The rest of the day is playing.
                </span>
              ) : null}
            </b>
          ) : delivered ? (
            <b>Done. The order has arrived.</b>
          ) : !moving ? (
            <>
              <b>The clock is on hold.</b>{" "}
              <span className="text-slate-600">
                Resume it to watch the plan happen.
              </span>
            </>
          ) : (
            <>
              <b>Watching live</b>{" "}
              <span className="text-slate-600">
                · each second is an hour of the day
              </span>
            </>
          )}
        </p>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="min-h-13 cursor-pointer rounded-2xl border border-slate-300 bg-white px-5 font-semibold disabled:opacity-50"
            disabled={props.busy}
            onClick={props.onStartOver}
            data-testid="start-over"
          >
            Start over
          </button>
          {outcome.finished && props.onReplay && (
            <button
              type="button"
              className="min-h-13 cursor-pointer rounded-2xl border border-slate-300 bg-white px-5 font-semibold disabled:opacity-50"
              disabled={props.busy}
              onClick={props.onReplay}
              data-testid="replay-decision"
            >
              ↺ Replay from the decision
            </button>
          )}
          {outcome.finished &&
            !moving &&
            minute < run.horizonMinute &&
            !props.onFixNext && (
              <button
                type="button"
                className={bigButton()}
                disabled={props.busy}
                onClick={props.onContinueDay}
                data-testid="continue-day"
              >
                ▶ Continue the rest of the day
              </button>
            )}
          {props.onFixNext ? (
            <button
              type="button"
              className={bigButton("red")}
              onClick={props.onFixNext}
              data-testid="fix-next"
            >
              Fix the next delivery →
            </button>
          ) : outcome.finished ? null : !moving ? (
            <button
              type="button"
              className={bigButton()}
              disabled={props.busy}
              onClick={props.onPlay}
              data-testid="play"
            >
              ▶ Resume the clock
            </button>
          ) : null}
        </div>
      </ActionBar>
    </>
  );
}
