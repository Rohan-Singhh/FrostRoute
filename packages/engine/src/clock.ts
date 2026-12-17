import { HORIZON_MINUTE, type Clock } from "../../contracts/src/index";

/**
 * The simulation minute a clock reads at a wall-clock time. Pure: the caller
 * passes the time, so the API, the browser and tests agree exactly.
 */
export function simMinuteAt(clock: Clock, nowMs: number): number {
  if (!clock.running) return clock.anchorMinute;
  const elapsedSeconds = Math.max(
    0,
    (nowMs - Date.parse(clock.anchorAt)) / 1000,
  );
  return Math.min(
    HORIZON_MINUTE,
    clock.anchorMinute + elapsedSeconds * clock.speed,
  );
}

/** Rounds to a millisecond-scale precision so stored anchors stay readable. */
export const roundMinute = (minute: number) => Math.round(minute * 1000) / 1000;
