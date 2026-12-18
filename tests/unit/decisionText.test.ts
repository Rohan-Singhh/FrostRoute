import { describe, expect, it } from "vitest";
import {
  advanceTo,
  applyPlan,
  planSet,
  stockDiff,
} from "../../packages/engine/src/index";
import {
  onArrivalText,
  receiptStockText,
  stockTaken,
} from "../../apps/web/src/plans";
import {
  WORKED_MINUTE,
  workedExample,
  workedOps,
  workedRates,
} from "../fixtures/workedExample";

/** The decision log's text for an approved substitution, on the worked example. */

const s = advanceTo(workedExample(), WORKED_MINUTE).snapshot;
const order = planSet(s, WORKED_MINUTE, {
  rates: workedRates(),
  ops: workedOps(),
}).orders[0]!;
const option = (strategy: string) =>
  order.comparison.options.find((o) => o.strategy === strategy)!;

describe("decision text", () => {
  it("names the free stock a plan takes, for the conflict test", () => {
    expect(stockTaken(option("substitute"))).toEqual({
      warehouseId: "WH-D",
      skuId: s.shipments.find((x) => x.id === "SHP-1")!.skuId,
      units: 100,
    });
    expect(stockTaken(option("wait"))).toBeNull();
    expect(stockTaken(option("detour"))).toBeNull();
  });

  it("says what was set aside now and what moves on arrival", () => {
    const sub = option("substitute");
    const applied = applyPlan(s, sub, workedOps());
    if (!applied.ok) throw new Error("not applied");
    const rows = stockDiff(s, applied.snapshot);
    const d = s.stock.find((r) => r.warehouseId === "WH-D")!;
    expect(rows.map((r) => receiptStockText(applied.snapshot, r))).toEqual([
      `Warehouse D: on the shelf ${d.available} → ${d.available - 100}, set aside for orders ${d.reserved} → ${d.reserved + 100}`,
    ]);
    const move = sub.changes.stockMoves.find((m) => m.from === "in-transit")!;
    expect(
      onArrivalText(
        applied.snapshot,
        { shipmentIds: applied.shipmentIds } as Parameters<
          typeof onArrivalText
        >[1],
        move,
      ),
    ).toBe(
      "When Truck 1 reaches Warehouse B, its 100 cartons are stored there.",
    );
  });
});
