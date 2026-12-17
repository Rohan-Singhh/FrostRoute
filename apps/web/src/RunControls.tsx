import {
  SIM_SPEEDS,
  type RunView,
} from "../../../packages/contracts/src/index";
import { clockAt } from "./format";

type Speed = (typeof SIM_SPEEDS)[number];
/** A clock command without its version: the caller adds the run's current version. */
export type Command =
  { action: "play" | "pause" | "reset" } | { action: "speed"; speed: Speed };

/** The clock in the top bar: the simulated time, play or pause, speed and reset. */
export function RunControls(props: {
  run: RunView;
  minute: number;
  busy: boolean;
  onCommand: (command: Command) => void;
  /** Reset sits with the technical details in the guided flow. */
  showReset?: boolean;
}) {
  const { run, minute, busy } = props;
  const ended = minute >= run.horizonMinute;
  const running = run.clock.running && !ended;
  return (
    <div
      className="flex flex-wrap items-center gap-2"
      role="group"
      aria-label="Simulation controls"
    >
      <div
        data-testid="sim-clock"
        data-minute={minute}
        title={`State saved at ${clockAt(Math.floor(run.settledMinute), run.clockStartLabel)} · version ${run.stateVersion}`}
      >
        <p className="flex items-center gap-1.5 text-[10px] font-bold tracking-wider text-slate-500 uppercase">
          <span
            className={`size-1.5 rounded-full ${running ? "animate-pulse bg-emerald-500" : "bg-amber-500"}`}
          />
          <span className="sm:hidden">Sim clock</span>
          <span className="hidden sm:inline">
            Simulated clock ·{" "}
            {running ? "running" : ended ? "day over" : "on hold"}
          </span>
        </p>
        <p className="font-display min-w-[5.5rem] text-xl leading-tight font-bold tabular-nums">
          {clockAt(minute, run.clockStartLabel).replace(/ IST/, "")}
          <span className="ml-1 text-xs font-medium text-slate-500">IST</span>
        </p>
      </div>
      <button
        type="button"
        className="min-h-10 cursor-pointer rounded-full border border-slate-300 bg-white px-3 text-sm font-semibold whitespace-nowrap disabled:opacity-50 sm:px-4"
        disabled={busy || ended}
        onClick={() => props.onCommand({ action: running ? "pause" : "play" })}
        aria-label={running ? "Hold the clock" : "Resume the clock"}
      >
        {running ? "❚❚ Hold" : ended ? "Day over" : "▶ Resume"}
      </button>
      <select
        aria-label="Replay speed"
        title="Replay speed: simulated minutes per real second"
        className="min-h-10 rounded-full border border-slate-300 bg-white px-2 text-sm sm:px-3"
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
            {s} min per sec
          </option>
        ))}
      </select>
      {props.showReset !== false && (
        <button
          type="button"
          className="min-h-10 cursor-pointer rounded-full border border-slate-300 bg-white px-3 text-sm disabled:opacity-50"
          disabled={busy}
          onClick={() => props.onCommand({ action: "reset" })}
        >
          Reset
        </button>
      )}
    </div>
  );
}
