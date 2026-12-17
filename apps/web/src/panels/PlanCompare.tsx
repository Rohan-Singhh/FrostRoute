import { useState } from "react";
import {
  MAX_PENALTY_PAISE_PER_HOUR,
  type ApprovalReceipt,
  type NetworkSnapshot,
  type OrderPlans,
  type PenaltyOverride,
  type PlanProposal,
} from "../../../../packages/contracts/src/index";
import { money } from "../costs";
import { penaltyInput } from "../plans";
import type { RefusedAttempt } from "./DecisionLog";

/** One plan picked for preview: it is drawn on the map, nothing is changed. */
export interface PlanSelection {
  orderId: string;
  optionId: string;
}

export interface PlansState {
  proposal: PlanProposal | null;
  busy: boolean;
  error: string | null;
}

/** Where the last approval stands: sending, approved (with its receipt) or refused. */
export interface DecisionState {
  busy: boolean;
  approved: ApprovalReceipt | null;
  refused: (RefusedAttempt & { freshMinute: number | null }) | null;
}

/** Units a simulated competing order takes at a warehouse, for the conflict demo. */
export interface CompetingTake {
  warehouseId: string;
  skuId: string;
  units: number;
}

/**
 * The plan to show first: the earliest-arriving plan that keeps every
 * deadline, when there is one, else the engine's recommendation. Ranking
 * itself is unchanged; this only picks which row opens.
 */
export function firstToShow(c: OrderPlans["comparison"]): string | null {
  const onTime = c.options
    .filter((o) => o.feasible && o.arrivals.every((a) => a.minutesLate === 0))
    .sort(
      (a, b) =>
        Math.max(...a.arrivals.map((x) => x.eta)) -
        Math.max(...b.arrivals.map((x) => x.eta)),
    );
  return onTime[0]?.id ?? c.recommendedId ?? null;
}

/** "What if lateness cost more?": a comparison-only late penalty per order. */
export function PenaltyWhatIf(props: {
  s: NetworkSnapshot;
  orderIds: string[];
  current: PenaltyOverride[];
  busy: boolean;
  what: (orderId: string) => string;
  onCompare: (penalties: PenaltyOverride[]) => void;
}) {
  const { s } = props;
  const own = (id: string) =>
    s.orders.find((o) => o.id === id)?.latePenaltyPaisePerHour ?? 0;
  const [text, setText] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      props.orderIds.map((id) => [
        id,
        String(
          (props.current.find((p) => p.orderId === id)?.paisePerHour ??
            own(id)) / 100,
        ),
      ]),
    ),
  );
  const parsed = props.orderIds.map((id) => ({
    orderId: id,
    paise: penaltyInput(text[id] ?? "", MAX_PENALTY_PAISE_PER_HOUR),
  }));
  const valid = parsed.every((p) => p.paise !== null);
  const changed = parsed
    .filter((p) => p.paise !== null && p.paise !== own(p.orderId))
    .map((p) => ({ orderId: p.orderId, paisePerHour: p.paise! }));
  return (
    <details className="text-xs text-slate-700" data-testid="what-if">
      <summary className="cursor-pointer text-slate-500 underline decoration-dotted">
        What if lateness cost more?
      </summary>
      <div className="mt-2 grid max-w-xl gap-2">
        <p>
          Try another late penalty to see whether the ranking changes. It is
          used for this comparison only; the order&apos;s contract is not
          changed.
        </p>
        {props.orderIds.map((id) => (
          <label key={id} className="grid gap-1">
            <span>
              Late penalty for the {props.what(id)}, rupees per hour (contract:{" "}
              {money(own(id))})
            </span>
            <input
              className="w-40 rounded border border-slate-300 px-2 py-1"
              inputMode="numeric"
              value={text[id] ?? ""}
              onChange={(e) => setText({ ...text, [id]: e.target.value })}
              data-testid={`penalty-${id}`}
            />
          </label>
        ))}
        {!valid && (
          <p className="text-red-700">
            Enter whole rupees, up to {money(MAX_PENALTY_PAISE_PER_HOUR)} an
            hour.
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="cursor-pointer rounded-lg border border-slate-300 px-3 py-1.5 disabled:opacity-50"
            disabled={!valid || props.busy}
            onClick={() => props.onCompare(changed)}
            data-testid="compare-what-if"
          >
            Compare with these penalties
          </button>
          {props.current.length > 0 && (
            <button
              type="button"
              className="cursor-pointer rounded-lg border border-slate-300 px-3 py-1.5 disabled:opacity-50"
              disabled={props.busy}
              onClick={() => {
                setText(
                  Object.fromEntries(
                    props.orderIds.map((id) => [id, String(own(id) / 100)]),
                  ),
                );
                props.onCompare([]);
              }}
            >
              Back to contract penalties
            </button>
          )}
        </div>
      </div>
    </details>
  );
}
