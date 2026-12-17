import type {
  NetworkSnapshot,
  RecoveryComparison,
  RunView,
} from "../../../../packages/contracts/src/index";
import type { OrderImpact } from "../../../../packages/engine/src/index";
import { clockAt } from "../format";
import { truckRole } from "../places";
import { orderLines, situation, type Tone } from "../story";
import { Pill } from "./NetworkPanel";
import { RecoveryPanel } from "./RecoveryPanel";

const TONE: Record<Tone, string> = {
  ok: "border-emerald-200 bg-emerald-50 text-emerald-900",
  warn: "border-amber-200 bg-amber-50 text-amber-900",
  bad: "border-red-200 bg-red-50 text-red-900",
};

/** Where the ETAs come from, beside the numbers they explain. */
function EstimateNote({ s }: { s: NetworkSnapshot }) {
  const speeds = s.roads.speedsKmh;
  return (
    <details className="text-xs text-slate-600" data-testid="estimate-note">
      <summary className="cursor-pointer text-slate-500 underline decoration-dotted">
        ETAs are estimates · how?
      </summary>
      <p className="mt-1 max-w-3xl">
        {s.roads.source}
        {speeds &&
          ` Assumed speeds: expressway ${speeds.expressway} km/h, national highway ${speeds.highway}, state road ${speeds.state}, town and city streets ${speeds.city}.`}{" "}
        Fog is simulated, not weather data.
      </p>
    </details>
  );
}

/**
 * The top of the page: what is happening, which orders are at risk and what
 * each truck is doing, in plain language. Every time and delay is computed
 * from the run's state.
 */
export function StoryPanel(props: {
  run: RunView;
  live: NetworkSnapshot;
  impacts: OrderImpact[];
  recovery: RecoveryComparison[];
}) {
  const { run, live, impacts } = props;
  const at = (m: number) => clockAt(m, run.clockStartLabel);
  const lines = orderLines(live, impacts);
  const headline = situation(lines[0], at);
  return (
    <section
      className="rounded-2xl bg-white p-5 shadow-sm"
      aria-label="Situation"
    >
      <p
        className={`rounded-xl border px-4 py-3 text-base font-medium ${TONE[headline.tone]}`}
        data-testid="situation"
        data-tone={headline.tone}
      >
        {headline.text}
      </p>
      <div className="mt-1 px-1">
        <EstimateNote s={live} />
      </div>
      <RecoveryPanel
        comparisons={props.recovery}
        s={live}
        at={at}
        what={(id) => lines.find((l) => l.orderId === id)?.what ?? id}
      />

      <h3 className="mt-5 text-sm font-semibold">Orders</h3>
      <ul className="mt-2 grid gap-2 text-sm" data-testid="impacts">
        {lines.map(({ orderId, what, impact: i, tone, cause }) => (
          <li
            key={orderId}
            className="flex flex-wrap items-center gap-x-2 gap-y-1"
            data-testid={`impact-${orderId}`}
            data-status={i.status}
          >
            <span className="font-medium">{what}</span>
            <span className="text-slate-600">
              {i.delivered ? "arrived" : "ETA"} {at(i.revisedEta)}
              {i.delayMinutes > 0 && ` (planned ${at(i.originalEta)})`} ·
              deadline {at(i.deadlineMinute)} ({i.deadlineType})
            </span>
            <Pill
              tone={
                tone === "bad" ? "red" : tone === "warn" ? "amber" : "emerald"
              }
            >
              {i.status === "threatened"
                ? `at risk · ${i.minutesLate} min late`
                : i.status === "late"
                  ? `late · ${i.minutesLate} min`
                  : i.status === "delayed"
                    ? `${i.delayMinutes} min later, still on time`
                    : `on time · ${i.deadlineMinute - i.revisedEta} min spare`}
            </Pill>
            {cause && <span className="text-xs text-slate-500">{cause}</span>}
            {i.holds.map((h) => (
              <span
                key={`${h.shipmentId}-${h.startMinute}`}
                className="text-xs text-slate-600"
              >
                {live.vehicles.find((v) => v.id === h.vehicleId)?.name ??
                  h.vehicleId}{" "}
                holds at{" "}
                {live.locations.find((l) => l.id === h.nodeId)?.name ??
                  live.roads.junctions.find((j) => j.id === h.nodeId)?.name ??
                  h.nodeId}{" "}
                {at(Math.floor(h.startMinute)).replace(/ .*$/, "")}–
                {at(Math.ceil(h.endMinute))}
                {h.permitted ? "" : " (not a permitted stop)"}
              </span>
            ))}
          </li>
        ))}
      </ul>

      <h3 className="mt-5 text-sm font-semibold">Trucks</h3>
      <ul className="mt-2 grid gap-1 text-sm" data-testid="trucks">
        {live.vehicles.map((v) => (
          <li key={v.id} data-testid={`truck-${v.id}`}>
            <span className="mr-1 inline-flex h-5 w-5 items-center justify-center rounded-full bg-sky-600 text-[10px] font-bold text-white">
              {v.id.replace("TRK-", "T")}
            </span>
            <span className="font-medium">{v.name}</span>{" "}
            <span className="text-slate-600">{truckRole(live, v.id, at)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
