import { describe, expect, it } from "vitest";
import {
  arrivalWords,
  deadlineWords,
  otherDeliveries,
  otherDeliveriesWords,
} from "../../apps/web/src/costs";

/** The day's result, per order: without recovery → with it → other deliveries. */

const hhmm = (m: number) => {
  const t = 5 * 60 + m;
  return `${String(Math.floor(t / 60) % 24).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
};
const customer = (id: string) => (id === "ORD-2" ? "Agra cold store" : id);

const arrival = (
  orderId: string,
  plannedEta: number,
  eta: number,
  minutesLate = 0,
) => ({ orderId, plannedEta, eta, minutesLate, plannedMinutesLate: 0 });

describe("arrival and deadline words", () => {
  it("gives an arrival with its lateness", () => {
    expect(arrivalWords(753, 63, hhmm)).toBe("17:33, 1 h 3 min late");
    expect(arrivalWords(548, 0, hhmm)).toBe("14:08, on time");
  });

  it("says whether the deadline was met", () => {
    const d = { delivered: true, deadlineMinute: 690 };
    expect(deadlineWords({ ...d, minutesLate: 0 }, hhmm)).toBe("met 16:30");
    expect(deadlineWords({ ...d, minutesLate: 66 }, hhmm)).toBe(
      "1 h 6 min late, missed 16:30",
    );
    expect(
      deadlineWords({ ...d, delivered: false, minutesLate: 0 }, hhmm),
    ).toBe("not delivered today");
  });
});

describe("other deliveries", () => {
  it("is not affected when the plan only changes the orders it recovers", () => {
    const changes = otherDeliveries([
      { orderIds: ["ORD-1"], arrivals: [arrival("ORD-1", 600, 548)] },
    ]);
    expect(changes).toEqual([]);
    expect(otherDeliveriesWords(changes, customer, hhmm)).toBe("not affected");
  });

  it("ignores another order whose arrival did not move", () => {
    expect(
      otherDeliveries([
        {
          orderIds: ["ORD-1"],
          arrivals: [arrival("ORD-1", 600, 548), arrival("ORD-2", 400, 400)],
        },
      ]),
    ).toEqual([]);
  });

  it("names another order the plan made later, and by how much", () => {
    const changes = otherDeliveries([
      {
        orderIds: ["ORD-1"],
        arrivals: [arrival("ORD-1", 600, 548), arrival("ORD-2", 400, 425)],
      },
    ]);
    expect(changes).toEqual([
      { orderId: "ORD-2", before: 400, after: 425, minutesLate: 0 },
    ]);
    expect(otherDeliveriesWords(changes, customer, hhmm)).toBe(
      "Agra cold store 25 min later (12:05, on time)",
    );
  });

  it("keeps the first baseline and the last arrival across plans", () => {
    const changes = otherDeliveries([
      { orderIds: ["ORD-1"], arrivals: [arrival("ORD-2", 400, 425)] },
      { orderIds: ["ORD-3"], arrivals: [arrival("ORD-2", 425, 380)] },
    ]);
    expect(changes).toEqual([
      { orderId: "ORD-2", before: 400, after: 380, minutesLate: 0 },
    ]);
    expect(otherDeliveriesWords(changes, customer, hhmm)).toBe(
      "Agra cold store 20 min earlier (11:20, on time)",
    );
  });

  it("leaves out an order moved back to where it was", () => {
    expect(
      otherDeliveries([
        { orderIds: ["ORD-1"], arrivals: [arrival("ORD-2", 400, 425)] },
        { orderIds: ["ORD-3"], arrivals: [arrival("ORD-2", 425, 400)] },
      ]),
    ).toEqual([]);
  });
});
