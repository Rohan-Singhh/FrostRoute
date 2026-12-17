import type { NetworkSnapshot } from "../../../packages/contracts/src/index";
import type { OrderImpact } from "../../../packages/engine/src/index";

/**
 * Plain-language lines about the run, built from its state. Nothing here
 * knows the demo's times: every number comes from the engine's impacts.
 */

export type Tone = "ok" | "warn" | "bad";

/**
 * Was this lateness approved? An approval that accepted a late arrival
 * settles the order, until more fog makes it later than approved.
 */
export function approvedLate(
  receipts: readonly {
    arrivals: readonly { orderId: string; eta: number }[];
  }[],
  impact: OrderImpact,
): boolean {
  return receipts.some((r) =>
    r.arrivals.some(
      (a) => a.orderId === impact.orderId && impact.revisedEta <= a.eta,
    ),
  );
}

/** Orders that will miss their deadline and nobody has approved that. */
export function ordersAtRisk(
  receipts: Parameters<typeof approvedLate>[0],
  impacts: readonly OrderImpact[],
): OrderImpact[] {
  return impacts.filter(
    (i) => i.status === "threatened" && !approvedLate(receipts, i),
  );
}

export interface OrderLine {
  orderId: string;
  /** "100 units of thermal blankets for Lucknow city hospital" */
  what: string;
  impact: OrderImpact;
  tone: Tone;
  /** "Fog on Yamuna Expressway belt, Jewar to Agra", when fog changed it. */
  cause?: string;
}

const RISK: Record<OrderImpact["status"], number> = {
  threatened: 3,
  late: 2,
  delayed: 1,
  "on-time": 0,
};

export function orderLines(
  s: NetworkSnapshot,
  impacts: OrderImpact[],
): OrderLine[] {
  const place = new Map(s.locations.map((l) => [l.id, l.name]));
  return impacts
    .map((impact): OrderLine => {
      const order = s.orders.find((o) => o.id === impact.orderId)!;
      const sku = s.skus.find((k) => k.id === order.skuId);
      const item = (sku?.name ?? order.skuId).split(/[,(]/)[0]!.trim();
      const zones = impact.disruptionIds
        .map((id) => s.disruptions.find((d) => d.id === id)?.zoneId)
        .map((z) => s.fogZones.find((f) => f.id === z)?.name)
        .filter((n): n is string => !!n);
      return {
        orderId: order.id,
        what: `${order.quantity} units of ${item.toLowerCase()} for ${place.get(order.customerId) ?? order.customerId}`,
        impact,
        tone:
          impact.status === "threatened" || impact.status === "late"
            ? "bad"
            : impact.status === "delayed"
              ? "warn"
              : "ok",
        cause: zones.length
          ? `Fog on the ${[...new Set(zones)].join(" and the ")}`
          : undefined,
      };
    })
    .sort((a, b) => {
      const ra = RISK[a.impact.status];
      const rb = RISK[b.impact.status];
      if (ra !== rb) return rb - ra;
      // Then hard deadlines and priority orders first.
      const oa = s.orders.find((o) => o.id === a.orderId)!;
      const ob = s.orders.find((o) => o.id === b.orderId)!;
      const weight = (o: typeof oa) =>
        (o.deadlineType === "hard" ? 2 : 0) +
        (o.priority === "priority" ? 1 : 0);
      return weight(ob) - weight(oa) || a.orderId.localeCompare(b.orderId);
    });
}

/** The one sentence at the top of the page: the order most at risk. */
export function situation(
  line: OrderLine | undefined,
  at: (minute: number) => string,
): { tone: Tone; text: string } {
  if (!line) return { tone: "ok", text: "No deliveries are planned." };
  const i = line.impact;
  const deadline = `${at(i.deadlineMinute)} ${i.deadlineType} deadline`;
  const because = line.cause ? `${line.cause}: ` : "";
  switch (i.status) {
    case "threatened":
      return {
        tone: "bad",
        text: `${because}${line.what} now arrive ${at(i.revisedEta)}, ${i.minutesLate} min past the ${deadline}.`,
      };
    case "late":
      return {
        tone: "bad",
        text: `${because}${line.what} arrived ${at(i.revisedEta)}, ${i.minutesLate} min past the ${deadline}.`,
      };
    case "delayed":
      return {
        tone: "warn",
        text: `${because}${line.what} now arrive ${at(i.revisedEta)}, ${i.delayMinutes} min later than planned but inside the ${deadline}.`,
      };
    default:
      return {
        tone: "ok",
        text: i.delivered
          ? `Delivered: ${line.what} arrived ${at(i.revisedEta)}, ${i.deadlineMinute - i.revisedEta} min before the ${deadline}.`
          : `On time: ${line.what} arrive ${at(i.revisedEta)}, ${i.deadlineMinute - i.revisedEta} min before the ${deadline}.`,
      };
  }
}
