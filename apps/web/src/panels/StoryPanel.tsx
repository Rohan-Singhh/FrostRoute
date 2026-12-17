import { useState, type ReactNode } from "react";
import type {
  NetworkSnapshot,
  RunView,
} from "../../../../packages/contracts/src/index";
import {
  HORIZON_MINUTE,
  MAX_DISRUPTIONS,
} from "../../../../packages/contracts/src/index";
import type { OrderImpact } from "../../../../packages/engine/src/index";
import { clockAt } from "../format";
import { PRESET_FOG } from "../fog";
import { orderLines, situation, type Tone } from "../story";
import type { FogRequest } from "./FogPanel";
import { Pill } from "./NetworkPanel";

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

type StepState = "done" | "now" | "next" | "later";

function Step(props: {
  n: number;
  state: StepState;
  title: string;
  children?: ReactNode;
}) {
  const dot = {
    done: "bg-emerald-600 text-white",
    now: "bg-slate-900 text-white",
    next: "bg-white text-slate-700 ring-1 ring-slate-300",
    later: "bg-slate-100 text-slate-400",
  }[props.state];
  return (
    <li
      className={`flex min-w-0 gap-2 ${props.state === "later" ? "text-slate-400" : ""}`}
      data-state={props.state}
    >
      <span
        className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold ${dot}`}
      >
        {props.state === "done" ? "✓" : props.n}
      </span>
      <div className="min-w-0 text-sm">
        <p className="font-medium">{props.title}</p>
        {props.children}
      </div>
    </li>
  );
}

/**
 * The top of the page: what is happening, what to do next and which orders
 * are at risk, in plain language. Every time and delay is computed from the
 * run's state.
 */
export function StoryPanel(props: {
  run: RunView;
  live: NetworkSnapshot;
  impacts: OrderImpact[];
  minute: number;
  busy: boolean;
  onFog: (request: FogRequest) => Promise<boolean>;
}) {
  const { run, live, impacts, minute, busy } = props;
  const at = (m: number) => clockAt(m, run.clockStartLabel);
  const lines = orderLines(live, impacts);
  const headline = situation(lines[0], at);
  const [pending, setPending] = useState<FogRequest | null>(null);

  const zone = live.fogZones.find((z) => z.id === PRESET_FOG.zoneId);
  const ended = minute >= HORIZON_MINUTE;
  const started = minute > 0 || run.clock.running;
  const fogged = live.disruptions.length > 0;

  async function sendPreset() {
    const start = Math.min(HORIZON_MINUTE - 1, Math.ceil(minute));
    const request: FogRequest = pending ?? {
      eventId: crypto.randomUUID(),
      kind: "fog",
      zoneId: PRESET_FOG.zoneId,
      startMinute: start,
      endMinute: Math.min(HORIZON_MINUTE, start + PRESET_FOG.lastsMinutes),
      effect: PRESET_FOG.effect,
    };
    setPending(request);
    if (await props.onFog(request)) setPending(null);
  }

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

      <ol className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <Step n={1} state={started ? "done" : "now"} title="Start the day">
          <p className="text-xs text-slate-500">
            Press Play above. 30 min/s runs the day in under a minute.
          </p>
        </Step>
        <Step
          n={2}
          state={fogged ? "done" : started ? "now" : "next"}
          title={PRESET_FOG.label}
        >
          <button
            className="mt-1 cursor-pointer rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
            disabled={
              busy ||
              ended ||
              !zone ||
              live.disruptions.length >= MAX_DISRUPTIONS
            }
            onClick={() => void sendPreset()}
            data-testid="preset-fog"
          >
            {pending ? "Retry sending fog" : "Send dense fog for 4 h"}
          </button>
          {!zone && (
            <p className="mt-1 text-xs text-slate-500">
              This run's map has no Yamuna Expressway belt. Start a new run.
            </p>
          )}
        </Step>
        <Step
          n={3}
          state={fogged ? "now" : "later"}
          title="See what is at risk"
        >
          <p className="text-xs">On the map and in the orders below.</p>
        </Step>
        <Step n={4} state="later" title="Compare recovery options">
          <p className="text-xs">
            Coming next: wait, detour, store and resupply, transfer, split.
          </p>
        </Step>
        <Step n={5} state="later" title="Approve one plan">
          <p className="text-xs">Coming next.</p>
        </Step>
      </ol>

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
    </section>
  );
}
