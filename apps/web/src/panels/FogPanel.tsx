import { useState } from "react";
import type {
  FogEffect,
  NetworkSnapshot,
  RunView,
} from "../../../../packages/contracts/src/index";
import {
  HORIZON_MINUTE,
  MAX_DISRUPTIONS,
} from "../../../../packages/contracts/src/index";
import {
  disruptionPhase,
  type OrderImpact,
} from "../../../../packages/engine/src/index";
import { clockAt } from "../format";
import { describeFog } from "../fog";
import { Pill } from "./NetworkPanel";

/** A fog request without its version: the caller adds the run's current one. */
export interface FogRequest {
  eventId: string;
  kind: "fog";
  zoneId: string;
  startMinute: number;
  endMinute: number;
  effect: FogEffect;
}

const EFFECTS: Record<string, FogEffect> = {
  "slow-40": { type: "slowdown", speedPercent: 40 },
  "slow-60": { type: "slowdown", speedPercent: 60 },
  "slow-25": { type: "slowdown", speedPercent: 25 },
  closure: { type: "closure" },
};
const EFFECT_LABELS: Record<string, string> = {
  "slow-40": "Dense: 40% speed",
  "slow-60": "Moderate: 60% speed",
  "slow-25": "Very dense: 25% speed",
  closure: "Roads closed",
};

/**
 * Injects simulated fog and shows what it does to orders. The event ID is
 * made once per submission and kept until the server accepts it, so a retry
 * after a network failure cannot add the fog twice.
 */
export function FogPanel(props: {
  run: RunView;
  live: NetworkSnapshot;
  impacts: OrderImpact[];
  minute: number;
  busy: boolean;
  onFog: (request: FogRequest) => Promise<boolean>;
}) {
  const { run, live, impacts, minute, busy } = props;
  const at = (m: number) => clockAt(m, run.clockStartLabel);
  const [zoneId, setZoneId] = useState(live.fogZones[0]?.id ?? "");
  const [effect, setEffect] = useState("slow-40");
  const [delay, setDelay] = useState(0);
  const [hours, setHours] = useState(4);
  const [pending, setPending] = useState<FogRequest | null>(null);

  const ended = minute >= HORIZON_MINUTE;
  const full = live.disruptions.length >= MAX_DISRUPTIONS;
  const startMinute = Math.min(HORIZON_MINUTE - 1, Math.ceil(minute) + delay);
  const endMinute = Math.min(HORIZON_MINUTE, startMinute + hours * 60);

  // A change to the form is a different event; an unchanged retry is the same one.
  const edit =
    <T,>(set: (v: T) => void) =>
    (v: T) => {
      setPending(null);
      set(v);
    };

  async function submit() {
    const request: FogRequest = pending ?? {
      eventId: crypto.randomUUID(),
      kind: "fog",
      zoneId,
      startMinute,
      endMinute,
      effect: EFFECTS[effect]!,
    };
    setPending(request);
    if (await props.onFog(request)) setPending(null);
  }

  const affected = impacts.filter((i) => i.status !== "on-time");
  const disruptions = [...live.disruptions].sort(
    (a, b) => a.startMinute - b.startMinute || a.id.localeCompare(b.id),
  );

  return (
    <section
      className="rounded-2xl bg-white p-5 shadow-sm"
      aria-label="Fog disruptions"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-lg font-semibold">Fog</h2>
        <p className="text-xs text-slate-500">
          <span className="mr-1 rounded bg-amber-100 px-1.5 py-0.5 font-medium text-amber-800">
            Simulated
          </span>
          Fog slows or closes every road mostly inside its zone, from its start
          time only.
        </p>
      </div>

      <div className="mt-3 flex flex-wrap items-end gap-3 text-sm">
        <label className="grid gap-1">
          <span className="text-xs text-slate-500">Zone</span>
          <select
            aria-label="Fog zone"
            className="rounded-lg border border-slate-300 px-2 py-1.5"
            value={zoneId}
            onChange={(e) => edit(setZoneId)(e.target.value)}
          >
            {live.fogZones.map((z) => (
              <option key={z.id} value={z.id}>
                {z.name}
              </option>
            ))}
          </select>
        </label>
        <label className="grid gap-1">
          <span className="text-xs text-slate-500">Effect</span>
          <select
            aria-label="Fog effect"
            className="rounded-lg border border-slate-300 px-2 py-1.5"
            value={effect}
            onChange={(e) => edit(setEffect)(e.target.value)}
          >
            {Object.keys(EFFECTS).map((k) => (
              <option key={k} value={k}>
                {EFFECT_LABELS[k]}
              </option>
            ))}
          </select>
        </label>
        <label className="grid gap-1">
          <span className="text-xs text-slate-500">Starts</span>
          <select
            aria-label="Fog starts"
            className="rounded-lg border border-slate-300 px-2 py-1.5"
            value={delay}
            onChange={(e) => edit(setDelay)(Number(e.target.value))}
          >
            <option value={0}>Now</option>
            <option value={30}>In 30 min</option>
            <option value={60}>In 1 hour</option>
            <option value={120}>In 2 hours</option>
          </select>
        </label>
        <label className="grid gap-1">
          <span className="text-xs text-slate-500">Lasts</span>
          <select
            aria-label="Fog lasts"
            className="rounded-lg border border-slate-300 px-2 py-1.5"
            value={hours}
            onChange={(e) => edit(setHours)(Number(e.target.value))}
          >
            {[1, 2, 4, 6].map((h) => (
              <option key={h} value={h}>
                {h} hour{h === 1 ? "" : "s"}
              </option>
            ))}
          </select>
        </label>
        <button
          className="cursor-pointer rounded-lg bg-slate-900 px-4 py-2 text-white disabled:opacity-50"
          disabled={busy || ended || full || !zoneId}
          onClick={() => void submit()}
        >
          {pending ? "Retry adding fog" : "Add fog"}
        </button>
      </div>
      <p className="mt-2 text-xs text-slate-500">
        {ended
          ? "The simulated day is over. Reset the run to add fog."
          : full
            ? `This run holds the most fog events (${MAX_DISRUPTIONS}). Reset it to start again.`
            : `From about ${at(startMinute)} to ${at(endMinute)}. If the clock has moved on when it arrives, the fog starts at the current minute.`}
      </p>

      {disruptions.length > 0 && (
        <ul className="mt-4 space-y-1 text-sm" data-testid="disruptions">
          {disruptions.map((d) => {
            const phase = disruptionPhase(d, minute);
            return (
              <li key={d.id} className="flex flex-wrap items-center gap-2">
                <Pill
                  tone={
                    phase === "active"
                      ? "amber"
                      : phase === "upcoming"
                        ? "sky"
                        : "slate"
                  }
                >
                  {phase}
                </Pill>
                {describeFog(d, live, at)}
              </li>
            );
          })}
        </ul>
      )}

      {live.disruptions.length > 0 && (
        <div className="mt-4" data-testid="impacts">
          <h3 className="text-sm font-semibold">Orders affected</h3>
          {affected.length === 0 ? (
            <p className="mt-1 text-sm text-slate-600">
              No order arrives later than planned.
            </p>
          ) : (
            <ul className="mt-1 space-y-1 text-sm">
              {affected.map((i) => (
                <li key={i.orderId} data-testid={`impact-${i.orderId}`}>
                  <strong>{i.orderId}</strong>{" "}
                  {i.delivered ? "delivered" : "now due"} {at(i.revisedEta)},
                  planned {at(i.originalEta)} ({i.delayMinutes} min later).
                  Deadline {at(i.deadlineMinute)} ({i.deadlineType}):{" "}
                  {i.status === "threatened" ? (
                    <Pill tone="red">
                      threatened · {i.minutesLate} min late
                    </Pill>
                  ) : i.status === "late" ? (
                    <Pill tone="amber">{i.minutesLate} min late</Pill>
                  ) : (
                    <Pill tone="emerald">
                      {i.deadlineMinute - i.revisedEta} min spare
                    </Pill>
                  )}
                  {i.holds.map((h) => (
                    <span
                      key={`${h.shipmentId}-${h.startMinute}`}
                      className="ml-2 text-xs text-slate-600"
                    >
                      {h.vehicleId} holds at{" "}
                      {live.locations.find((l) => l.id === h.nodeId)?.name ??
                        live.roads.junctions.find((j) => j.id === h.nodeId)
                          ?.name ??
                        h.nodeId}{" "}
                      {at(Math.floor(h.startMinute)).replace(/ .*$/, "")}–
                      {at(Math.ceil(h.endMinute))}
                      {h.permitted ? "" : " (not a permitted stop)"}
                    </span>
                  ))}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
