import {
  SIM_SPEEDS,
  type RunView,
} from "../../../packages/contracts/src/index";
import { clockAt } from "./format";

type Speed = (typeof SIM_SPEEDS)[number];
/** A clock command without its version: the caller adds the run's current version. */
export type Command =
  | { action: "play"; untilMinute?: number }
  | { action: "pause" | "reset" }
  | { action: "speed"; speed: Speed };

/** The clock in the top bar: the simulated time, play or pause, speed and reset. */
export function RunControls(props: {
  run: RunView;
  minute: number;
  /**
   * The clock is moving now (clockMoving): false when paused, at the end of
   * the day, or stopped at the minute it was told to play until.
   */
  moving: boolean;
  busy: boolean;
  onCommand: (command: Command) => void;
  /** Resume: moves the clock on as the page decides (by default, plain play). */
  onPlay?: () => void;
  /**
   * False where the clock must stay held (while plans are compared): Resume
   * is not offered there, only Hold if the clock still moves.
   */
  canResume?: boolean;
  /** Reset sits with the technical details in the guided flow. */
  showReset?: boolean;
}) {
  const { run, minute, busy } = props;
  const ended = minute >= run.horizonMinute;
  const running = props.moving && !ended;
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
            {running
              ? `running · ${run.clock.speed === 60 ? "1 hour" : `${run.clock.speed} min`} a second`
              : ended
                ? "day over"
                : "on hold"}
          </span>
        </p>
        <p className="font-display min-w-[5.5rem] text-xl leading-tight font-bold tabular-nums">
          {clockAt(minute, run.clockStartLabel).replace(/ IST/, "")}
          <span className="ml-1 text-xs font-medium text-slate-500">IST</span>
        </p>
      </div>
      {(running || props.canResume !== false) && (
        <button
          type="button"
          className="min-h-10 cursor-pointer rounded-full border border-slate-300 bg-white px-3 text-sm font-semibold whitespace-nowrap disabled:opacity-50 sm:px-4"
          disabled={busy || ended}
          onClick={() =>
            running
              ? props.onCommand({ action: "pause" })
              : props.onPlay
                ? props.onPlay()
                : props.onCommand({ action: "play" })
          }
          aria-label={running ? "Hold the clock" : "Resume the clock"}
        >
          {running ? "❚❚ Hold" : ended ? "Day over" : "▶ Resume"}
        </button>
      )}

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
