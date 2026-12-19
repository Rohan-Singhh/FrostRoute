import type { ReactNode } from "react";
import type {
  NetworkSnapshot,
  RunView,
} from "../../../../packages/contracts/src/index";
import type { OrderImpact } from "../../../../packages/engine/src/index";
import { duration } from "../costs";
import { clockAt } from "../format";
import { eventLabel } from "../events";
import { truckDetails } from "../places";
import { Kpis } from "./Kpis";
import { statusText, stopShown } from "../story";
import { deadlineWhy } from "../policy";
import { dayOutcome, orderStatuses } from "../status";
import { ActionBar, Badge, DeadlineLine, TechDetails, bigButton } from "../ui";

const TRUCK_COLOUR = {
  warn: "bg-amber-500",
  info: "bg-blue-600",
  muted: "bg-slate-500",
  ok: "bg-slate-500",
};

export function TruckChip(props: { n: string; colour: string }) {
  return (
    <span
      className={`inline-flex h-7 flex-none items-center gap-1 rounded-full px-2 text-xs font-extrabold text-white ${props.colour}`}
    >
      <svg width="16" height="12" viewBox="0 0 20 14" aria-hidden="true">
        <path d="M1 1h11v9H1zM12 4h4.5l3 3v3H12z" fill="#fff" />
        <circle cx="5" cy="11.5" r="2" fill="#fff" />
        <circle cx="16" cy="11.5" r="2" fill="#fff" />
      </svg>
      {props.n}
    </span>
  );
}

/**
 * Step 3: the day as it happens. One banner says what matters (a decision
 * needed, trouble expected, late, or all on time), the map shows where, and
 * the bar at the bottom says what to do. Every status comes from status.ts,
 * so a late delivery stays late here, in the list and on the result.
 */
export function Live(props: {
  run: RunView;
  live: NetworkSnapshot;
  impacts: OrderImpact[];
  minute: number;
  /** The clock is moving now (not paused, not stopped at its stop). */
  moving: boolean;
  plansBusy: boolean;
  busy: boolean;
  onOpenPlans: () => void;
  /** Leave the late delivery as it is and play until it arrives. */
  onContinueWithout: () => void;
  /** Play to the next stop. */
  onPlay: () => void;
  onAddFog: () => void;
  onDone: () => void;
  map: ReactNode;
  tech: ReactNode;
}) {
  const { run, live, impacts, minute, moving } = props;
  const at = (m: number) => clockAt(m, run.clockStartLabel);
  const hhmm = (m: number) => at(m).replace(/ .*$/, "");
  const statuses = orderStatuses(run, live, impacts, minute);
  const outcome = dayOutcome(run, live, impacts, minute);
  const head = statuses[0];
  const impactOf = (orderId: string) =>
    impacts.find((i) => i.orderId === orderId);
  const customer = (orderId: string) => {
    const id = live.orders.find((o) => o.id === orderId)?.customerId ?? "";
    return live.locations.find((l) => l.id === id)?.name ?? id;
  };
  const what = (orderId: string) => {
    const o = live.orders.find((x) => x.id === orderId);
    return o ? `${o.quantity} cartons` : "";
  };
  const decision = head?.state === "decision-needed";
  const fixed = run.receipts.length > 0;
  const until = run.clock.untilMinute;
  // Only a stop the page can explain: never one for a breakdown ahead.
  const stopping =
    moving && until !== undefined && stopShown(statuses, impacts, until);
  // What affects the order: every event on its trip, in words that match
  // the event's kind and phase now.
  const causes = (orderId: string) =>
    live.disruptions
      .filter((d) => impactOf(orderId)?.disruptionIds.includes(d.id))
      .map((d) => eventLabel(live, d, minute, hhmm).line);

  let banner: ReactNode;
  if (head && decision) {
    const i = impactOf(head.orderId)!;
    const why = causes(head.orderId);
    const reason = deadlineWhy(live, head.orderId, run.clockStartLabel);
    banner = (
      <section
        className="rounded-3xl border border-rose-200 bg-rose-50 px-6 py-6 sm:px-7"
        data-testid="at-risk"
      >
        {moving ? (
          <p
            className="mb-3 inline-flex rounded-full bg-white px-3 py-1 text-sm font-semibold text-rose-800"
            data-testid="continuing"
          >
            Continuing without a fix
            {stopping ? `: the clock stops at ${hhmm(until)}` : ""}
          </p>
        ) : (
          <p
            className="mb-3 inline-flex rounded-full bg-rose-600 px-3 py-1 text-sm font-bold text-white"
            data-testid="decision-banner"
            data-minute={minute}
          >
            Decision needed at {hhmm(minute)}
          </p>
        )}
        <p className="text-sm font-bold tracking-wide text-rose-800 uppercase">
          {why.length ? why.join(" · ") : "Delivery at risk"}
        </p>
        <h1 className="font-display mt-2 text-3xl leading-tight font-bold sm:text-4xl">
          {customer(head.orderId)}&apos;s delivery will be{" "}
          <span className="text-rose-700" data-testid="minutes-late">
            {duration(head.minutesLate)} late
          </span>
          .
        </h1>
        <p className="mt-1.5 text-slate-600" data-testid="situation">
          {customer(head.orderId)} needs {what(head.orderId)} by{" "}
          {hhmm(head.deadlineMinute)}. They now arrive at {hhmm(head.eta)}.
          {moving
            ? ""
            : " The clock is stopped while you decide: nothing moves until you choose."}
        </p>
        {reason && (
          <p
            className="mt-2 text-sm text-slate-600"
            data-testid="live-deadline-reason"
          >
            <b className="text-ink">{reason.heading}</b> {reason.reason}
          </p>
        )}
        <DeadlineLine impact={i} at={at} />
      </section>
    );
  } else if (head && head.state === "trouble-expected") {
    const stopAt = head.causeMinute ?? minute;
    banner = (
      <section
        className="rounded-3xl border border-amber-200 bg-amber-50 px-6 py-6 sm:px-7"
        data-testid="trouble-expected"
      >
        <p className="text-sm font-bold tracking-wide text-amber-800 uppercase">
          Trouble expected at {hhmm(Math.ceil(stopAt))}
        </p>
        <h1 className="font-display mt-2 text-3xl leading-tight font-bold sm:text-4xl">
          {causes(head.orderId).join(" · ") || "Trouble is expected ahead"}.
        </h1>
        <p className="mt-1.5 text-slate-600" data-testid="situation">
          If nothing changes, {customer(head.orderId)}&apos;s delivery will be{" "}
          {duration(head.minutesLate)} late.{" "}
          {stopping
            ? `The clock stops at ${hhmm(until)} so you can decide.`
            : `Play the day: it stops at ${hhmm(Math.ceil(stopAt))} so you can decide.`}
        </p>
      </section>
    );
  } else if (
    head &&
    (head.state === "delivered-late" || head.state === "not-delivered")
  ) {
    const approved = run.receipts.some(
      (r) =>
        r.orderIds.includes(head.orderId) &&
        r.arrivals.some((a) => a.orderId === head.orderId && a.minutesLate > 0),
    );
    banner = (
      <section
        className="rounded-3xl border border-rose-200 bg-rose-50 px-6 py-6 sm:px-7"
        data-testid="day-missed"
      >
        <p className="text-sm font-bold tracking-wide text-rose-800 uppercase">
          {outcome.finished ? outcome.headline : statusText(head)}
        </p>
        <h1 className="font-display mt-2 text-3xl leading-tight font-bold sm:text-4xl">
          {head.state === "delivered-late"
            ? `${customer(head.orderId)} got its order at ${hhmm(head.eta)}, ${duration(head.minutesLate)} late.`
            : `${customer(head.orderId)}'s order was not delivered today.`}
        </h1>
        <p className="mt-1.5 text-slate-600" data-testid="situation">
          The deadline was {hhmm(head.deadlineMinute)}.
          {approved
            ? " You approved a plan that arrives after the deadline."
            : ""}
        </p>
      </section>
    );
  } else if (head && head.state === "recovery-underway") {
    const late = head.minutesLate > 0;
    banner = (
      <section
        className={`rounded-3xl border px-6 py-6 sm:px-7 ${late ? "border-amber-200 bg-amber-50" : "border-blue-200 bg-blue-50"}`}
        data-testid="all-clear"
      >
        <p
          className={`text-sm font-bold tracking-wide uppercase ${late ? "text-amber-800" : "text-blue-800"}`}
        >
          {statusText(head)}
        </p>
        <h1 className="font-display mt-2 text-3xl leading-tight font-bold sm:text-4xl">
          {customer(head.orderId)} gets its order at {hhmm(head.eta)},{" "}
          {late ? `${duration(head.minutesLate)} late.` : "on time."}
        </h1>
        <p className="mt-1.5 text-slate-600" data-testid="situation">
          {late
            ? `You approved a plan that arrives after the ${hhmm(head.deadlineMinute)} deadline.`
            : `Your approved plan arrives before the ${hhmm(head.deadlineMinute)} deadline.`}
        </p>
      </section>
    );
  } else if (head && head.state === "on-time" && head.delayed) {
    const i = impactOf(head.orderId)!;
    banner = (
      <section
        className="rounded-3xl border border-amber-200 bg-amber-50 px-6 py-6 sm:px-7"
        data-testid="all-clear"
      >
        <p className="text-sm font-bold tracking-wide text-amber-800 uppercase">
          Slower, still on time
        </p>
        <h1 className="font-display mt-2 text-3xl leading-tight font-bold sm:text-4xl">
          {customer(head.orderId)}&apos;s delivery is {duration(i.delayMinutes)}{" "}
          later, but still on time.
        </h1>
        <p className="mt-1.5 text-slate-600" data-testid="situation">
          It now arrives at {hhmm(head.eta)}, before the{" "}
          {hhmm(head.deadlineMinute)} deadline.
        </p>
      </section>
    );
  } else {
    const delivered = head?.state === "delivered-on-time";
    banner = (
      <section
        className="rounded-3xl border border-emerald-200 bg-emerald-50 px-6 py-6 sm:px-7"
        data-testid="all-clear"
      >
        <p className="text-sm font-bold tracking-wide text-emerald-800 uppercase">
          {fixed
            ? "Recovered"
            : live.disruptions.length
              ? "No delivery affected"
              : "A clear day"}
        </p>
        <h1 className="font-display mt-2 text-3xl leading-tight font-bold sm:text-4xl">
          {outcome.finished
            ? "Every delivery arrived on time."
            : "All deliveries are on time."}
        </h1>
        {head && (
          <p className="mt-1.5 text-slate-600" data-testid="situation">
            {customer(head.orderId)}
            {delivered ? " received its order at " : " gets its order at "}
            {hhmm(head.eta)},{" "}
            {duration(Math.max(0, head.deadlineMinute - head.eta))} before the{" "}
            {hhmm(head.deadlineMinute)} deadline.
          </p>
        )}
      </section>
    );
  }

  return (
    <>
      <main className="mx-auto max-w-[1440px] px-4 pt-5 pb-10 sm:px-8">
        {banner}
        <Kpis run={run} live={live} impacts={impacts} minute={minute} at={at} />
        <div className="mt-4 flex flex-wrap gap-4">
          <div className="min-w-0 flex-[999_1_560px]">{props.map}</div>
          <div className="flex min-w-0 flex-[1_1_280px] flex-col gap-3">
            <section className="rounded-2xl border border-line bg-white p-5">
              <p className="text-xs font-bold tracking-wide text-slate-500 uppercase">
                Deliveries
              </p>
              <ul className="mt-3 grid gap-3" data-testid="impacts">
                {statuses.map((o) => {
                  const done =
                    o.state === "delivered-on-time" ||
                    o.state === "delivered-late";
                  return (
                    <li
                      key={o.orderId}
                      className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1"
                      data-testid={`impact-${o.orderId}`}
                      data-status={impactOf(o.orderId)?.status}
                      data-state={o.state}
                    >
                      <span className="min-w-0">
                        <span className="block font-semibold">
                          {customer(o.orderId)}
                        </span>
                        <span className="text-sm text-slate-600">
                          {done ? "arrived" : "arrives"} {hhmm(o.eta)} ·
                          deadline {hhmm(o.deadlineMinute)}
                        </span>
                      </span>
                      <Badge tone={o.tone}>{statusText(o)}</Badge>
                    </li>
                  );
                })}
              </ul>
            </section>
            <section className="rounded-2xl border border-line bg-white p-5">
              <p className="text-xs font-bold tracking-wide text-slate-500 uppercase">
                Trucks
              </p>
              <ul className="mt-3 grid gap-2.5 text-sm" data-testid="trucks">
                {live.vehicles.map((v) => {
                  const t = truckDetails(live, impacts, v.id, minute, at);
                  return (
                    <li
                      key={v.id}
                      className="flex items-center gap-2.5"
                      data-testid={`truck-${v.id}`}
                    >
                      <TruckChip
                        n={v.id.replace(/\D+/g, "")}
                        colour={TRUCK_COLOUR[t?.tone ?? "muted"]}
                      />
                      <span>
                        <b>{v.name}</b> {t?.state}
                      </span>
                    </li>
                  );
                })}
              </ul>
              <p className="mt-3 text-sm text-slate-500">
                Hover or tap a truck on the map to see its load.
              </p>
            </section>
          </div>
        </div>
        <TechDetails>{props.tech}</TechDetails>
      </main>
      <ActionBar>
        {decision && !moving ? (
          <>
            <p className="text-base text-slate-600">
              There are ways to fix this.{" "}
              <b className="text-ink">Compare them side by side.</b>
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className="min-h-13 cursor-pointer rounded-2xl border border-slate-300 bg-white px-5 font-semibold disabled:opacity-50"
                disabled={props.busy || props.plansBusy}
                onClick={props.onContinueWithout}
                data-testid="continue-without"
              >
                Continue without intervention
              </button>
              <button
                type="button"
                className={bigButton("red")}
                disabled={props.plansBusy}
                onClick={props.onOpenPlans}
                data-testid="open-plans"
              >
                {props.plansBusy
                  ? "Working out the options…"
                  : "See how to fix it →"}
              </button>
            </div>
          </>
        ) : outcome.finished || (fixed && !decision) ? (
          <>
            <p className="text-base text-slate-600" data-testid="day-running">
              {outcome.finished
                ? outcome.headline
                : moving
                  ? "Your plan is under way. The clock stops when the delivery arrives, or if something new needs a decision."
                  : "The clock is on hold."}
            </p>
            <button
              type="button"
              className={bigButton(
                outcome.missed.length || outcome.undelivered.length
                  ? "ink"
                  : "green",
              )}
              onClick={props.onDone}
              data-testid="to-done"
            >
              {outcome.finished ? "See the result →" : "Track the delivery →"}
            </button>
          </>
        ) : (
          <>
            {!moving && minute === 0 && !live.disruptions.length ? (
              <button
                type="button"
                className="min-h-11 cursor-pointer text-slate-700 underline"
                onClick={props.onAddFog}
                data-testid="add-fog"
              >
                ← Add fog instead
              </button>
            ) : (
              <span />
            )}
            <p className="text-base text-slate-600" data-testid="day-running">
              {moving
                ? stopping
                  ? `The day runs at one hour a second, and stops at ${hhmm(until)}${statuses.some((o) => o.state === "trouble-expected") ? " for your decision" : decision ? " when the late delivery arrives" : " when the last delivery arrives"}.`
                  : "The day runs at one hour a second."
                : "The clock is on hold."}
            </p>
            {!moving && (
              <button
                type="button"
                className={bigButton()}
                disabled={props.busy}
                onClick={props.onPlay}
                data-testid="play-day"
              >
                ▶ Play
              </button>
            )}
          </>
        )}
      </ActionBar>
    </>
  );
}
