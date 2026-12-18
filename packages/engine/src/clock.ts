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
    clock.untilMinute ?? HORIZON_MINUTE,
    clock.anchorMinute + elapsedSeconds * clock.speed,
  );
}

/**
 * Is the clock moving at a wall-clock time? False when paused, at the end of
 * the day, or once it has reached the minute it was told to play until.
 */
export function clockMoving(clock: Clock, nowMs: number): boolean {
  if (!clock.running) return false;
  const minute = simMinuteAt(clock, nowMs);
  return minute < Math.min(HORIZON_MINUTE, clock.untilMinute ?? HORIZON_MINUTE);
}

/** Rounds to a millisecond-scale precision so stored anchors stay readable. */
export const roundMinute = (minute: number) => Math.round(minute * 1000) / 1000;
