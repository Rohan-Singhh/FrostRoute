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
      <p
        className="font-display min-w-[5.5rem] text-xl font-bold tabular-nums"
        data-testid="sim-clock"
        data-minute={minute}
        title={`State saved at ${clockAt(Math.floor(run.settledMinute), run.clockStartLabel)} · version ${run.stateVersion}`}
      >
        {clockAt(minute, run.clockStartLabel).replace(/ IST/, "")}
        <span className="ml-1 text-xs font-medium text-slate-500">IST</span>
      </p>
      <button
        type="button"
        className="min-h-10 cursor-pointer rounded-full bg-ink px-4 text-sm font-semibold text-white disabled:opacity-50"
        disabled={busy || ended}
        onClick={() => props.onCommand({ action: running ? "pause" : "play" })}
      >
        {running ? "Pause" : ended ? "Day ended" : "Play"}
      </button>
      <select
        aria-label="Speed"
        className="min-h-10 rounded-full border border-slate-300 bg-white px-3 text-sm"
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
            {s} min/s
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
