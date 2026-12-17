import {
  SIM_SPEEDS,
  type RunView,
} from "../../../packages/contracts/src/index";
import { clockAt } from "./format";

type Speed = (typeof SIM_SPEEDS)[number];
/** A clock command without its version: the caller adds the run's current version. */
export type Command =
  { action: "play" | "pause" | "reset" } | { action: "speed"; speed: Speed };

export function RunControls(props: {
  run: RunView;
  minute: number;
  busy: boolean;
  onCommand: (command: Command) => void;
}) {
  const { run, minute, busy } = props;
  const ended = minute >= run.horizonMinute;
  const running = run.clock.running && !ended;
  const pct = (minute / run.horizonMinute) * 100;

  return (
    <section
      className="flex flex-wrap items-center gap-4 rounded-2xl bg-white p-4 shadow-sm"
      aria-label="Simulation controls"
    >
      <div className="min-w-32">
        <p className="text-xs text-slate-500">Simulation time</p>
        <p
          className="text-2xl font-semibold tabular-nums"
          data-testid="sim-clock"
          data-minute={minute}
        >
          {clockAt(minute, run.clockStartLabel)}
        </p>
      </div>

      <button
        className="cursor-pointer rounded-lg bg-slate-900 px-4 py-2 text-sm text-white disabled:opacity-50"
        disabled={busy || ended}
        onClick={() => props.onCommand({ action: running ? "pause" : "play" })}
      >
        {running ? "Pause" : ended ? "Day ended" : "Play"}
      </button>

      <label className="flex items-center gap-2 text-sm">
        Speed
        <select
          aria-label="Speed"
          className="rounded-lg border border-slate-300 px-2 py-1.5"
          value={run.clock.speed}
          disabled={busy}
          onChange={(e) =>
            props.onCommand({
              action: "speed",
              speed: Number(e.target.value) as Speed,
            })
          }
        >
          {SIM_SPEEDS.map((s) => (
            <option key={s} value={s}>
              {s} min / s
            </option>
          ))}
        </select>
      </label>

      <button
        className="cursor-pointer rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:opacity-50"
        disabled={busy}
        onClick={() => props.onCommand({ action: "reset" })}
      >
        Reset
      </button>

      <div className="min-w-48 flex-1">
        <div
          className="h-2 overflow-hidden rounded-full bg-slate-100"
          role="progressbar"
          aria-label="Day progress"
          aria-valuemin={0}
          aria-valuemax={run.horizonMinute}
          aria-valuenow={minute}
        >
          <div className="h-full bg-sky-500" style={{ width: `${pct}%` }} />
        </div>
        <p className="mt-1 text-xs text-slate-500">
          {running ? "Running" : "Paused"} · state saved at{" "}
          {clockAt(Math.floor(run.settledMinute), run.clockStartLabel)} · v
          {run.stateVersion}
        </p>
      </div>
    </section>
  );
}
