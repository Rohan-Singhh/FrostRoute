import { describe, expect, it } from "vitest";
import type { PlanProposal } from "../../packages/contracts/src/index";
import { advanceTo, planSet } from "../../packages/engine/src/index";
import { planFeatures, routeFeatures } from "../../apps/web/src/map/layers";
import {
  penaltyInput,
  proposalStatus,
  savingText,
  stockChanges,
  stopText,
} from "../../apps/web/src/plans";
import {
  WORKED_MINUTE,
  workedExample,
  workedOps,
  workedRates,
} from "../fixtures/workedExample";

/** The page's text and map preview for a proposal, on the worked example. */

const s = advanceTo(workedExample(), WORKED_MINUTE).snapshot;
const set = planSet(s, WORKED_MINUTE, {
  rates: workedRates(),
  ops: workedOps(),
});
const order = set.orders[0]!;
const option = (strategy: string) =>
  order.comparison.options.find((o) => o.strategy === strategy)!;
const stopsOf = (id: string) =>
  order.stops.find((x) => x.optionId === id)!.stops;

describe("plan text", () => {
  it("says what each stop change means, in plain words", () => {
    const sub = option("substitute");
    expect(stopsOf(sub.id).map((x) => stopText(s, x))).toEqual([
      "Truck 1 unloads its 100 cartons at Warehouse B to be stored, instead of going on to Customer C.",
      "Truck 2 loads 100 cartons at Warehouse D.",
      "Truck 2 delivers 100 cartons to Customer C.",
    ]);
    const detour = option("detour");
    expect(stopText(s, stopsOf(detour.id)[0]!)).toBe(
      "Truck 1 takes a new route from Junction BX via Warehouse B, Junction YNR, Junction SML.",
    );
  });

  it("lists the warehouses whose end-of-day stock a plan changes", () => {
    const preview = order.previews.find(
      (p) => p.optionId === option("substitute").id,
    )!;
    expect(stockChanges(s, preview)).toEqual([
      "Warehouse B: stored 0 → 100",
      "Warehouse D: on the shelf 150 → 50",
    ]);
    const wait = order.previews.find((p) => p.optionId === option("wait").id)!;
    expect(stockChanges(s, wait)).toEqual([]);
  });

  it("claims a saving only when every cost is known", () => {
    expect(
      savingText({ optionId: "x", paise: 129_300, definitive: true }),
    ).toBe("Saves ₹1,293 against waiting");
    expect(savingText({ optionId: "x", paise: -500, definitive: true })).toBe(
      "Costs ₹5 more than waiting",
    );
    const partial = savingText({
      optionId: "x",
      paise: 129_300,
      definitive: false,
    })!;
    expect(partial).not.toMatch(/^Saves/);
    expect(partial).toContain("no saving is claimed");
    expect(savingText(undefined)).toBeNull();
  });

  it("tells a current proposal from one the run or the clock has left behind", () => {
    const p = {
      stateVersion: 4,
      expiresAt: "2026-12-18T00:15:00.000Z",
    } as PlanProposal;
    const before = Date.parse("2026-12-18T00:10:00.000Z");
    expect(proposalStatus(p, 4, before)).toBe("current");
    expect(proposalStatus(p, 5, before)).toBe("run-changed");
    expect(proposalStatus(p, 4, Date.parse(p.expiresAt))).toBe("expired");
  });

  it("reads a typed penalty as whole rupees within the limit", () => {
    expect(penaltyInput("600", 10_000_000)).toBe(60_000);
    expect(penaltyInput(" 0 ", 10_000_000)).toBe(0);
    for (const bad of ["", "-1", "1.5", "abc", "100001"]) {
      expect(penaltyInput(bad, 10_000_000)).toBeNull();
    }
  });
});

describe("previewing a plan on the map", () => {
  it("draws the new roads, the roads left and the changed stops, without touching the committed routes", () => {
    const before = structuredClone(s);
    const committed = routeFeatures(s);
    const detour = option("detour");
    const f = planFeatures(s, detour, stopsOf(detour.id));
    const roads = (role: string) =>
      f.features
        .filter((x) => x.properties?.role === role)
        .map((x) => x.properties?.roadId);
    expect(roads("new")).toEqual(detour.changes.reroutes[0]!.route);
    expect(roads("dropped")).toEqual(["E-BX-KNL", "E-KNL-H", "E-H-D", "E-D-C"]);
    expect(
      f.features.filter((x) => x.properties?.role === "stop"),
    ).toHaveLength(1);
    expect(s).toEqual(before);
    expect(routeFeatures(s)).toEqual(committed);
  });

  it("draws a replacement trip's whole route, and nothing for waiting", () => {
    const sub = option("substitute");
    const f = planFeatures(s, sub, stopsOf(sub.id));
    const newRoads = f.features
      .filter((x) => x.properties?.role === "new")
      .map((x) => x.properties?.roadId);
    expect(newRoads).toEqual([
      ...sub.changes.reroutes[0]!.route,
      ...sub.changes.newShipments[0]!.route,
    ]);
    expect(planFeatures(s, option("wait"), []).features).toEqual([]);
  });
});
