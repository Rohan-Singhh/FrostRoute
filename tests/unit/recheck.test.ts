import { describe, expect, it } from "vitest";
import {
  advanceTo,
  applyPlan,
  orderRecovery,
  planSignature,
  recheckPlan,
  stockDiff,
  tripStart,
  type RecoveryContext,
} from "../../packages/engine/src/index";
import {
  WORKED_MINUTE,
  workedExample,
  workedOps,
  workedRates,
} from "../fixtures/workedExample";

/**
 * Checking a proposed plan again when it is approved, on the worked example
 * (synthetic network, test-only rates): a plan is applied as it stands at
 * the approval minute, and refused when the stock it needs is gone or the
 * truck has moved past where it was to start.
 */

const SUBSTITUTE = "substitute:SHP-1:WH-B:WH-D";
const ctx: RecoveryContext = { rates: workedRates(), ops: workedOps() };
const proposedAt = (minute: number) => {
  const s = advanceTo(workedExample(), minute).snapshot;
  return orderRecovery(s, "ORD-1", minute, ctx)!.options.find(
    (o) => o.id === SUBSTITUTE,
  )!;
};

describe("recheckPlan", () => {
  it("returns the plan as worked out again when nothing has changed", () => {
    const s = workedExample();
    const proposed = proposedAt(WORKED_MINUTE);
    const checked = recheckPlan(s, WORKED_MINUTE, ctx, proposed);
    expect(checked).toEqual({ ok: true, option: proposed });
  });

  it("keeps the same physical changes but takes fresh times a few minutes later", () => {
    const proposed = proposedAt(WORKED_MINUTE);
    const later = WORKED_MINUTE + 5;
    expect(
      tripStart(advanceTo(workedExample(), later).snapshot, "SHP-1", later)
        ?.nodeId,
    ).toBe(proposed.changes.reroutes[0]!.fromNodeId);
    const s = advanceTo(workedExample(), later).snapshot;
    const checked = recheckPlan(s, later, ctx, proposed);
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    expect(planSignature(checked.option)).toBe(planSignature(proposed));
    // Loading at D starts at the approval minute, so C is supplied 5 minutes later.
    expect(checked.option.arrivals[0]!.eta).toBe(proposed.arrivals[0]!.eta + 5);
  });

  it("refuses once the stock the plan needs has been taken", () => {
    const proposed = proposedAt(WORKED_MINUTE);
    const s = workedExample();
    const d = s.stock.find((r) => r.warehouseId === "WH-D")!;
    const left = 99;
    d.reserved += d.available - left;
    d.available = left;
    const checked = recheckPlan(s, WORKED_MINUTE, ctx, proposed);
    expect(checked.ok).toBe(false);
    if (checked.ok) return;
    expect(checked.rejections.map((r) => r.code)).toContain("stock-short");
  });

  it("refuses once the truck has moved past where the plan starts", () => {
    const proposed = proposedAt(WORKED_MINUTE);
    const from = proposed.changes.reroutes[0]!.fromNodeId;
    let minute = WORKED_MINUTE;
    while (
      tripStart(advanceTo(workedExample(), minute).snapshot, "SHP-1", minute)
        ?.nodeId === from
    ) {
      minute++;
    }
    const s = advanceTo(workedExample(), minute).snapshot;
    const checked = recheckPlan(s, minute, ctx, proposed);
    expect(checked.ok).toBe(false);
    if (checked.ok) return;
    expect(checked.rejections[0]!.message).toMatch(/moved on/);
  });

  it("lists exactly the stock rows an applied plan changes", () => {
    const s = workedExample();
    const applied = applyPlan(s, proposedAt(WORKED_MINUTE), ctx.ops);
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    const rows = stockDiff(s, applied.snapshot);
    expect(rows.map((r) => r.warehouseId)).toEqual(["WH-D"]);
    const [d] = rows;
    expect(d!.after.available).toBe(d!.before.available - 100);
    expect(d!.after.reserved).toBe(d!.before.reserved + 100);
  });
});
