import { describe, expect, it } from "vitest";
import {
  NetworkSnapshotSchema,
  OrderSchema,
  type Disruption,
  type NetworkSnapshot,
} from "../../packages/contracts/src/index";
import {
  advanceTo,
  edgesInZone,
  planSet,
  routeTimeline,
} from "../../packages/engine/src/index";
import { loadFixture, recoveryContextFor } from "../../apps/api/src/fixtures";
import { clockAt } from "../../apps/web/src/format";
import { whyItWorks } from "../../apps/web/src/plans";
import { deadlineWhy } from "../../apps/web/src/policy";

/** "Why this works" and the deadline's reason, on the winter corridor. */

const ctx = recoveryContextFor("winter-corridor")!;
const corridor = (): NetworkSnapshot =>
  structuredClone(loadFixture("winter-corridor")!.snapshot);
const hhmm = (m: number) => clockAt(m, "05:00 IST").replace(/ .*$/, "");

function fogAtAgra(s: NetworkSnapshot): Disruption {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    kind: "fog",
    zoneId: "FOG-AGE",
    edgeIds: edgesInZone(
      s,
      s.fogZones.find((z) => z.id === "FOG-AGE")!,
    ),
    injectedMinute: 0,
    startMinute: 0,
    endMinute: 360,
    effect: { type: "closure" },
    requestDigest: "0".repeat(64),
  };
}

/** The hospital's plans with the default fog (FOG-AGE closed 05:00–11:00). */
function fogPlans() {
  const s = corridor();
  s.disruptions = [fogAtAgra(s)];
  const order = planSet(s, 0, ctx).orders.find(
    (o) => o.comparison.orderId === "ORD-1",
  )!;
  const plan = (id: string) =>
    order.comparison.options.find((o) => o.id === id)!;
  return { s, plan };
}

describe("why this works", () => {
  it("backs the Kanpur substitute with its stock, truck, storage room and Jaipur", () => {
    const { s, plan } = fogPlans();
    const lines = whyItWorks(
      s,
      "ORD-1",
      plan("substitute:SHP-1:WH-B:WH-D"),
      hhmm,
    );
    expect(lines).toEqual([
      "Kanpur DC has 150 cartons free on the shelf; this plan takes 100, leaving 50.",
      "Truck 2 is free at Kanpur DC (no other trip booked) and sets off at 06:00.",
      "Agra warehouse has room: 360 of its 600 spaces in use, 460 after storing the 100 cartons.",
      "Jaipur store's delivery is not affected.",
    ]);
  });

  it("reads every figure from the run, not from the demo's numbers", () => {
    const { s, plan } = fogPlans();
    const option = plan("substitute:SHP-1:WH-B:WH-D");
    s.stock.find((r) => r.warehouseId === "WH-D")!.available = 140;
    s.stock.find((r) => r.warehouseId === "WH-B")!.available = 250;
    const lines = whyItWorks(s, "ORD-1", option, hhmm);
    expect(lines[0]).toBe(
      "Kanpur DC has 140 cartons free on the shelf; this plan takes 100, leaving 40.",
    );
    expect(lines[2]).toBe(
      "Agra warehouse has room: 310 of its 600 spaces in use, 410 after storing the 100 cartons.",
    );
  });

  it("does not call a truck free when it has another trip booked", () => {
    const { s, plan } = fogPlans();
    const option = plan("substitute:SHP-1:WH-B:WH-D");
    s.shipments.push({
      ...s.shipments.find((x) => x.id === "SHP-2")!,
      id: "SHP-9",
      vehicleId: "TRK-2",
      originId: "WH-D",
    });
    expect(whyItWorks(s, "ORD-1", option, hhmm)[1]).toBe(
      "Truck 2 leaves Kanpur DC at 06:00.",
    );
  });

  it("says waiting uses nothing extra", () => {
    const { s, plan } = fogPlans();
    expect(whyItWorks(s, "ORD-1", plan("wait:SHP-1"), hhmm)).toEqual([
      "Nothing extra is used: no other truck and no stock from any warehouse.",
      "Truck 1 keeps its 100 cartons, arriving at 17:33.",
      "Jaipur store's delivery is not affected.",
    ]);
  });

  it("names a delivery a plan makes later", () => {
    const { s, plan } = fogPlans();
    const option = structuredClone(plan("wait:SHP-1"));
    option.arrivals.push({
      orderId: "ORD-2",
      plannedEta: 300,
      eta: 345,
      minutesLate: 0,
      plannedMinutesLate: 0,
    });
    expect(whyItWorks(s, "ORD-1", option, hhmm).at(-1)).toBe(
      "Jaipur store's delivery arrives 45 min later.",
    );
  });

  it("keeps a recovery with two trucks to four lines", () => {
    const s0 = corridor();
    const x = s0.shipments.find((sh) => sh.id === "SHP-1")!;
    const reach = routeTimeline(s0, x).legs.find((l) => l.toNode === "J-JWR")!;
    const start = Math.ceil(reach.endMinute);
    s0.disruptions = [
      {
        id: "00000000-0000-4000-8000-0000000000b1",
        kind: "breakdown",
        vehicleId: "TRK-1",
        nodeId: "J-JWR",
        cause: "tyre-burst",
        edgeIds: [],
        injectedMinute: start,
        startMinute: start,
        endMinute: start + 150,
        effect: { type: "closure" },
        requestDigest: "0".repeat(64),
      },
    ];
    const s = advanceTo(s0, start).snapshot;
    const order = planSet(s, start, ctx).orders[0]!;
    const recover = order.comparison.options.find(
      (o) => o.feasible && o.strategy === "recover",
    )!;
    const lines = whyItWorks(s, "ORD-1", recover, hhmm);
    expect(lines).toHaveLength(4);
    expect(lines.some((t) => /reaches Truck 1 at \d\d:\d\d\.$/.test(t))).toBe(
      true,
    );
    expect(lines.some((t) => /after taking back the 100 cartons/.test(t))).toBe(
      true,
    );
  });
});

describe("why the deadline is hard", () => {
  it("gives the hospital's reason as invented demo data, apart from the late fee", () => {
    const why = deadlineWhy(corridor(), "ORD-1", "05:00 IST")!;
    expect(why.heading).toBe("Why is 16:30 a hard deadline?");
    expect(why.reason).toMatch(/^Invented for the demo: /);
    expect(why.reason).toContain("16:30");
    expect(why.lateFee).toBe("Late fee in the contract: ₹500 an hour");
  });

  it("shows nothing for an order without a reason", () => {
    expect(deadlineWhy(corridor(), "ORD-2", "05:00 IST")).toBeNull();
  });

  it("keeps the reason optional, so runs saved without it still load", () => {
    const s = corridor();
    const { deadlineReason, ...older } = s.orders[0]!;
    expect(deadlineReason).toBeDefined();
    expect(OrderSchema.safeParse(older).success).toBe(true);
    const saved = { ...s, orders: [older, ...s.orders.slice(1)] };
    expect(NetworkSnapshotSchema.safeParse(saved).success).toBe(true);
  });

  it("rejects an empty or overlong reason", () => {
    const order = corridor().orders[0]!;
    const bad = (deadlineReason: string) =>
      OrderSchema.safeParse({ ...order, deadlineReason }).success;
    expect(bad(" ")).toBe(false);
    expect(bad("x".repeat(201))).toBe(false);
    expect(bad("x".repeat(200))).toBe(true);
  });
});
