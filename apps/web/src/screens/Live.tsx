import type { ReactNode } from "react";
import type {
  NetworkSnapshot,
  RunView,
} from "../../../../packages/contracts/src/index";
import type { OrderImpact } from "../../../../packages/engine/src/index";
import { duration, money } from "../costs";
import { clockAt } from "../format";
import { truckDetails } from "../places";
import { approvedLate, orderLines, ordersAtRisk } from "../story";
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

function Kpi(props: {
  label: string;
  value: string;
  sub: string;
  tone?: "bad" | "ok";
  testId: string;
}) {
  return (
    <div
      className="rounded-2xl border border-line bg-white px-4 py-3"
      data-testid={props.testId}
    >
      <p className="text-xs font-bold tracking-wide text-slate-500 uppercase">
        {props.label}
      </p>
      <p
        className={`font-display mt-0.5 text-2xl font-bold tabular-nums ${
          props.tone === "bad"
            ? "text-rose-700"
            : props.tone === "ok"
              ? "text-emerald-700"
              : ""
        }`}
      >
        {props.value}
      </p>
      <p className="text-xs text-slate-500">{props.sub}</p>
    </div>
  );
}

/** The figures a dispatcher watches, all from the run's own state. */
function Kpis(props: {
  run: RunView;
  live: NetworkSnapshot;
  impacts: OrderImpact[];
  minute: number;
  at: (m: number) => string;
}) {
  const { run, live, impacts, minute, at } = props;
  const onTime = impacts.filter((i) => i.minutesLate === 0).length;
  const risky = ordersAtRisk(run.receipts, impacts);
  const cartons = risky.reduce(
    (sum, i) =>
      sum + (live.orders.find((o) => o.id === i.orderId)?.quantity ?? 0),
    0,
  );
  const trucks = live.vehicles.map((v) =>
    truckDetails(live, impacts, v.id, minute, at),
  );
  const moving = trucks.filter((t) => t?.trip && t.trip.speedKmh > 0).length;
  const stopped = trucks.filter(
    (t) =>
      t?.trip && (t.trip.status === "held" || t.trip.status === "stranded"),
  ).length;
  const spent = run.receipts.reduce((sum, r) => sum + r.totalPaise, 0);
  return (
    <div
      className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4"
      data-testid="kpis"
    >
      <Kpi
        label="On time"
        value={`${onTime} of ${impacts.length}`}
        sub="deliveries meeting their deadline"
        tone={onTime === impacts.length ? "ok" : "bad"}
        testId="kpi-on-time"
      />
      <Kpi
        label="Cartons at risk"
        value={String(cartons)}
        sub={cartons ? "will arrive after the deadline" : "nothing at risk"}
        tone={cartons ? "bad" : "ok"}
        testId="kpi-at-risk"
      />
      <Kpi
        label="Trucks moving"
        value={`${moving} of ${live.vehicles.length}`}
        sub={stopped ? `${stopped} stopped by fog` : "none stopped by fog"}
        tone={stopped ? "bad" : undefined}
        testId="kpi-trucks"
      />
      <Kpi
        label="Recovery spend"
        value={money(spent)}
        sub={
          run.receipts.length
            ? `${run.receipts.length} plan${run.receipts.length > 1 ? "s" : ""} approved`
            : "no plan approved yet"
        }
        testId="kpi-spend"
      />
    </div>
  );
}

/**
 * Step 3: the day as it happens. One banner says what matters (late, or all
 * on time), the map shows where, and the bar at the bottom says what to do.
 */
export function Live(props: {
  run: RunView;
  live: NetworkSnapshot;
  impacts: OrderImpact[];
  minute: number;
  plansBusy: boolean;
  busy: boolean;
  onOpenPlans: () => void;
  onSpeedUp: () => void;
  onAddFog: () => void;
  onDone: () => void;
  map: ReactNode;
  tech: ReactNode;
}) {
  const { run, live, impacts, minute } = props;
  const at = (m: number) => clockAt(m, run.clockStartLabel);
  const hhmm = (m: number) => at(m).replace(/ .*$/, "");
  const all = orderLines(live, impacts);
  // A delivery that will be late and nobody approved that leads the page.
  const risky = all.find(
    (l) =>
      l.tone === "bad" &&
      !l.impact.delivered &&
      !approvedLate(run.receipts, l.impact),
  );
  const lines = risky ? [risky, ...all.filter((l) => l !== risky)] : all;
  const head = lines[0];
  const accepted =
    head && head.tone === "bad" && approvedLate(run.receipts, head.impact);
  const customer = (orderId: string) => {
    const id = live.orders.find((o) => o.id === orderId)?.customerId ?? "";
    return live.locations.find((l) => l.id === id)?.name ?? id;
  };
  const what = (orderId: string) => {
    const o = live.orders.find((x) => x.id === orderId);
    return o ? `${o.quantity} cartons` : "";
  };
  const atRisk = Boolean(risky);
  const delayed = head && head.tone === "warn";
  const allDone = lines.length > 0 && lines.every((l) => l.impact.delivered);
  const fixed = run.receipts.length > 0;
  const fog = live.disruptions.find(
    (d) => d.id === head?.impact.disruptionIds[0],
  );
  const fogName = fog
    ? (live.fogZones.find((z) => z.id === fog.zoneId)?.name ?? fog.zoneId)
    : null;

  let banner: ReactNode;
  if (atRisk && head) {
    const i = head.impact;
    banner = (
      <section
        className="rounded-3xl border border-rose-200 bg-rose-50 px-6 py-6 sm:px-7"
        data-testid="at-risk"
      >
        <p className="text-sm font-bold tracking-wide text-rose-800 uppercase">
          {fogName && fog
            ? `${fogName}: ${fog.effect.type === "closure" ? "closed" : "thick fog"} until ${hhmm(fog.endMinute)}`
            : "Delivery at risk"}
        </p>
        <h1 className="font-display mt-2 text-3xl leading-tight font-bold sm:text-4xl">
          {customer(head.orderId)}&apos;s delivery will be{" "}
          <span className="text-rose-700" data-testid="minutes-late">
            {duration(i.minutesLate)} late
          </span>
          .
        </h1>
        <p className="mt-1.5 text-slate-600" data-testid="situation">
          {customer(head.orderId)} needs {what(head.orderId)} by{" "}
          {hhmm(i.deadlineMinute)}. They now arrive at {hhmm(i.revisedEta)}.
        </p>
        <DeadlineLine impact={i} at={at} />
      </section>
    );
  } else if (accepted && head) {
    const i = head.impact;
    banner = (
      <section
        className="rounded-3xl border border-amber-200 bg-amber-50 px-6 py-6 sm:px-7"
        data-testid="all-clear"
      >
        <p className="text-sm font-bold tracking-wide text-amber-800 uppercase">
          {i.delivered ? "Arrived late, as approved" : "Late, as you approved"}
        </p>
        <h1 className="font-display mt-2 text-3xl leading-tight font-bold sm:text-4xl">
          {customer(head.orderId)}
          {i.delivered ? " got its order at " : " gets its order at "}
          {hhmm(i.revisedEta)}, {duration(i.minutesLate)} late.
        </h1>
        <p className="mt-1.5 text-slate-600" data-testid="situation">
          You approved a plan that arrives after the {hhmm(i.deadlineMinute)}{" "}
          deadline.
        </p>
      </section>
    );
  } else if (delayed) {
    const i = head.impact;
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
          It now arrives at {hhmm(i.revisedEta)}, before the{" "}
          {hhmm(i.deadlineMinute)} deadline.
        </p>
      </section>
    );
  } else {
    banner = (
      <section
        className="rounded-3xl border border-emerald-200 bg-emerald-50 px-6 py-6 sm:px-7"
        data-testid="all-clear"
      >
        <p className="text-sm font-bold tracking-wide text-emerald-800 uppercase">
          {fixed
            ? "Fixed"
            : live.disruptions.length
              ? "Fog, no harm"
              : "No fog today"}
        </p>
        <h1 className="font-display mt-2 text-3xl leading-tight font-bold sm:text-4xl">
          {allDone
            ? "Every delivery has arrived."
            : "All deliveries are on time."}
        </h1>
        {head && (
          <p className="mt-1.5 text-slate-600" data-testid="situation">
            {customer(head.orderId)}
            {head.impact.delivered
              ? " received its order at "
              : " gets its order at "}
            {hhmm(head.impact.revisedEta)},{" "}
            {head.impact.deadlineMinute - head.impact.revisedEta >= 0
              ? `${duration(head.impact.deadlineMinute - head.impact.revisedEta)} before the ${hhmm(head.impact.deadlineMinute)} deadline.`
              : `after the ${hhmm(head.impact.deadlineMinute)} deadline.`}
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
                {lines.map((l) => (
                  <li
                    key={l.orderId}
                    className="flex items-start justify-between gap-3"
                    data-testid={`impact-${l.orderId}`}
                    data-status={l.impact.status}
                  >
                    <span className="min-w-0">
                      <span className="block font-semibold">
                        {customer(l.orderId)}
                      </span>
                      <span className="text-sm text-slate-600">
                        {l.impact.delivered ? "arrived" : "arrives"}{" "}
                        {hhmm(l.impact.revisedEta)}
                      </span>
                    </span>
                    {l.impact.minutesLate > 0 ? (
                      <Badge tone="bad">
                        {duration(l.impact.minutesLate)} late
                      </Badge>
                    ) : (
                      <Badge tone="ok">on time</Badge>
                    )}
                  </li>
                ))}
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
              <p className="mt-3 text-xs text-slate-500">
                Hover or tap a truck on the map to see its load.
              </p>
            </section>
          </div>
        </div>
        <TechDetails>{props.tech}</TechDetails>
      </main>
      <ActionBar>
        {atRisk ? (
          <>
            <p className="text-base text-slate-600">
              There are ways to fix this.{" "}
              <b className="text-ink">Compare them side by side.</b>
            </p>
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
          </>
        ) : allDone || fixed ? (
          <>
            <button
              type="button"
              className="min-h-11 cursor-pointer text-slate-700 underline"
              onClick={props.onAddFog}
            >
              Add more fog
            </button>
            <button
              type="button"
              className={bigButton("green")}
              onClick={props.onDone}
              data-testid="to-done"
            >
              {fixed ? "Track the delivery →" : "Finish →"}
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              className="min-h-11 cursor-pointer text-slate-700 underline"
              onClick={props.onAddFog}
              data-testid="add-fog"
            >
              ← Add fog instead
            </button>
            <button
              type="button"
              className={bigButton()}
              disabled={props.busy || run.clock.speed === 60}
              onClick={props.onSpeedUp}
              data-testid="speed-up"
            >
              {run.clock.speed === 60
                ? "Running at full speed"
                : "Speed up the day →"}
            </button>
          </>
        )}
      </ActionBar>
    </>
  );
}
