import type {
  NetworkSnapshot,
  RunView,
} from "../../../../packages/contracts/src/index";
import {
  vehiclePositions,
  type OrderImpact,
} from "../../../../packages/engine/src/index";
import { wholeRupees } from "../costs";
import { stoppedBy } from "../places";
import { orderStatuses, type OrderState } from "../status";

/**
 * The four figures a dispatcher watches, all from the run's own state:
 * deliveries on time, cartons at risk, trucks moving or stopped, recovery spend.
 * Deliveries are counted from each order's one status (status.ts), so a late
 * delivery never counts as on time.
 */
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
      <p className="text-sm text-slate-500">{props.sub}</p>
    </div>
  );
}

/** Orders on track for their deadline, or delivered by it. */
const ON_TIME: OrderState[] = ["on-time", "delivered-on-time"];
/** Orders that will miss their deadline and have not arrived. */
const AT_RISK: OrderState[] = [
  "decision-needed",
  "trouble-expected",
  "not-delivered",
];

/** The strip's figures, worked out apart from the page so they can be tested. */
export interface KpiFigures {
  onTime: number;
  orders: number;
  /** "1 delivered late, 1 will miss the deadline", or "" when all is well. */
  onTimeNote: string;
  delivered: { late: number };
  cartonsAtRisk: number;
  moving: number;
  trucks: number;
  /** "1 stopped by fog, 1 broken down", or "" when none is stopped. */
  stoppedNote: string;
}

export function kpiFigures(
  run: Pick<RunView, "receipts">,
  live: NetworkSnapshot,
  impacts: readonly OrderImpact[],
  minute: number,
): KpiFigures {
  const orders = orderStatuses(run, live, impacts, minute);
  // A recovery counts as on time only while it still arrives by the deadline.
  const onTime = orders.filter(
    (o) =>
      ON_TIME.includes(o.state) ||
      (o.state === "recovery-underway" && o.minutesLate === 0),
  ).length;
  const late = orders.filter((o) => o.state === "delivered-late").length;
  const risky = orders.filter(
    (o) =>
      AT_RISK.includes(o.state) ||
      (o.state === "recovery-underway" && o.minutesLate > 0),
  );
  const cartonsAtRisk = risky.reduce(
    (sum, o) =>
      sum + (live.orders.find((x) => x.id === o.orderId)?.quantity ?? 0),
    0,
  );
  const onTimeNote = [
    late ? `${late} delivered late` : null,
    risky.length ? `${risky.length} will miss the deadline` : null,
  ]
    .filter(Boolean)
    .join(", ");

  // Each truck standing still, by what holds it.
  const causes = live.vehicles.map((v) => stoppedBy(live, v.id, minute));
  const count = (c: (typeof causes)[number]) =>
    causes.filter((x) => x === c).length;
  const stoppedNote = [
    count("fog") ? `${count("fog")} stopped by fog` : null,
    count("pile-up") ? `${count("pile-up")} stopped by a pile-up` : null,
    count("breakdown") ? `${count("breakdown")} broken down` : null,
  ]
    .filter(Boolean)
    .join(", ");
  const positions = vehiclePositions(live, minute);
  const moving = live.vehicles.filter((v) => {
    const p = positions.get(v.id);
    return p?.shipmentId && !p.hold && !p.stranded;
  }).length;
  return {
    onTime,
    orders: orders.length,
    onTimeNote,
    delivered: { late },
    cartonsAtRisk,
    moving,
    trucks: live.vehicles.length,
    stoppedNote,
  };
}

/** The figures a dispatcher watches, all from the run's own state. */
export function Kpis(props: {
  run: RunView;
  live: NetworkSnapshot;
  impacts: OrderImpact[];
  minute: number;
  at: (m: number) => string;
}) {
  const { run, live, impacts, minute } = props;
  const f = kpiFigures(run, live, impacts, minute);
  const spent = run.receipts.reduce((sum, r) => sum + r.totalPaise, 0);
  return (
    <div
      className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4"
      data-testid="kpis"
    >
      <Kpi
        label="On time"
        value={`${f.onTime} of ${f.orders}`}
        sub={f.onTimeNote || "deliveries meeting their deadline"}
        tone={f.onTime === f.orders ? "ok" : "bad"}
        testId="kpi-on-time"
      />
      <Kpi
        label="Cartons at risk"
        value={String(f.cartonsAtRisk)}
        sub={
          f.cartonsAtRisk
            ? "will arrive after the deadline"
            : f.delivered.late
              ? "none left at risk"
              : "nothing at risk"
        }
        tone={f.cartonsAtRisk ? "bad" : f.delivered.late ? undefined : "ok"}
        testId="kpi-at-risk"
      />
      <Kpi
        label="Trucks moving"
        value={`${f.moving} of ${f.trucks}`}
        sub={f.stoppedNote || "none stopped"}
        tone={f.stoppedNote ? "bad" : undefined}
        testId="kpi-trucks"
      />
      <Kpi
        label="Recovery spend"
        value={wholeRupees(spent)}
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
