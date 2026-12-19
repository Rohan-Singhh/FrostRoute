import { useEffect, useMemo, useRef, useState } from "react";
import type { RunView } from "../../../packages/contracts/src/index";
import {
  advanceTo,
  knownAt,
  orderImpacts,
  simMinuteAt,
  summarizeInventory,
} from "../../../packages/engine/src/index";

/**
 * The browser's copy of the simulation. The server stores only the clock
 * anchor and the state settled at the last command; between commands the
 * browser advances that state itself with the same engine, so nothing is
 * written per frame and a refresh shows exactly the same picture.
 */

/** A view plus the gap between the server's clock and this browser's. */
export interface Synced {
  run: RunView;
  /** Add to Date.now() to get the server's time. */
  offsetMs: number;
}

export function sync(run: RunView): Synced {
  // Ignores network latency (tens of ms), which moves the clock by well under a minute.
  return { run, offsetMs: Date.parse(run.serverTime) - Date.now() };
}

export const minuteNow = ({ run, offsetMs }: Synced) =>
  simMinuteAt(run.clock, Date.now() + offsetMs);

/**
 * The simulation minute, re-rendering only when the whole minute changes.
 * Positions on the map use their own animation loop for smooth movement.
 */
export function useWholeMinute(synced: Synced): number {
  const [minute, setMinute] = useState(() => Math.floor(minuteNow(synced)));
  const latest = useRef(synced);
  latest.current = synced;

  useEffect(() => {
    setMinute(Math.floor(minuteNow(synced)));
    if (!synced.run.clock.running) return;
    let frame = 0;
    const tick = () => {
      setMinute(Math.floor(minuteNow(latest.current)));
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [synced]);

  return minute;
}

/**
 * State at a minute: settled state advanced locally, plus the movements not
 * yet stored. The run moves with every disruption it holds, but the page
 * shows it as the dispatcher knows it then: a breakdown still ahead is left
 * out of the snapshot and the impacts until it happens (knownAt).
 */
export function liveStateAt(run: RunView, minute: number) {
  const at = Math.max(minute, run.settledMinute);
  const advanced = advanceTo(run.snapshot, at);
  const known = knownAt(advanced.snapshot, at);
  return {
    snapshot: known,
    inventory: summarizeInventory(advanced.snapshot),
    impacts: orderImpacts(known),
    pending: advanced.events,
  };
}

export function useLiveState(run: RunView, minute: number) {
  return useMemo(() => liveStateAt(run, minute), [run, minute]);
}
