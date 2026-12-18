import type { ReactNode } from "react";
import type {
  InventorySummary,
  NetworkSnapshot,
  RunView,
} from "../../../../packages/contracts/src/index";
import {
  vehiclePositions,
  type OrderImpact,
} from "../../../../packages/engine/src/index";
import { clockAt, kg, pct, rupees } from "../format";

function Section(props: { title: string; note?: string; children: ReactNode }) {
  return (
    <section className="min-w-0 rounded-2xl bg-white p-5 shadow-sm">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-lg font-semibold">{props.title}</h2>
        {props.note && <p className="text-xs text-slate-500">{props.note}</p>}
      </div>
      <div className="mt-3 overflow-x-auto">{props.children}</div>
    </section>
  );
}

function Table(props: {
  head: string[];
  rows: ReactNode[][];
  testId?: string;
}) {
  return (
    <table className="w-full text-sm" data-testid={props.testId}>
      <thead>
        <tr className="border-b border-slate-200 text-left text-xs tracking-wide text-slate-500 uppercase">
          {props.head.map((h) => (
            <th key={h} className="py-2 pr-4 font-medium whitespace-nowrap">
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {props.rows.map((cells, i) => (
          <tr key={i} className="border-b border-slate-100 last:border-0">
            {cells.map((c, j) => (
              <td key={j} className="py-2 pr-4 whitespace-nowrap tabular-nums">
                {c}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export const Pill = (props: {
  tone: "slate" | "amber" | "emerald" | "sky" | "red";
  children: ReactNode;
}) => {
  const tones = {
    slate: "bg-slate-100 text-slate-700",
    amber: "bg-amber-100 text-amber-800",
    emerald: "bg-emerald-100 text-emerald-800",
    sky: "bg-sky-100 text-sky-800",
    red: "bg-red-100 text-red-800",
  };
  return (
    <span
      className={`rounded-full px-2 py-0.5 text-xs font-medium ${tones[props.tone]}`}
    >
      {props.children}
    </span>
  );
};

/** Tables of the live state: the settled run advanced to the current minute. */
export function NetworkPanel({
  run,
  snapshot: s,
  inventory,
  impacts,
  minute,
}: {
  run: RunView;
  snapshot: NetworkSnapshot;
  inventory: InventorySummary[];
  impacts: OrderImpact[];
  minute: number;
}) {
  const name = new Map(
    [...s.locations, ...s.roads.junctions].map((l) => [l.id, l.name]),
  );
  const short = (id: string) => (name.get(id) ?? id).split(",")[0];
  const roads = new Map(s.roads.edges.map((e) => [e.id, e]));
  const positions = vehiclePositions(s, minute);
  const impactOf = new Map(impacts.map((i) => [i.orderId, i]));
  const sku = new Map(s.skus.map((k) => [k.id, k]));
  const at = (minute: number) => clockAt(minute, run.clockStartLabel);

  const vehicleLoad = (vehicleId: string) => {
    let grams = 0;
    let litres = 0;
    for (const x of s.shipments) {
      const k = sku.get(x.skuId);
      if (x.vehicleId !== vehicleId || x.status === "delivered" || !k) continue;
      grams += x.quantity * k.unitWeightGrams;
      litres += x.quantity * k.unitVolumeLitres;
    }
    return { grams, litres };
  };

  return (
    <div className="grid gap-5">
      <Section
        title="Inventory ledger"
        note="Every carton is in exactly one state. The total never changes within a run."
      >
        <Table
          testId="inventory"
          head={[
            "SKU",
            "Available",
            "Reserved",
            "Stored",
            "In transit",
            "Delivered",
            "Total",
          ]}
          rows={inventory.map((i) => [
            sku.get(i.skuId)?.name ?? i.skuId,
            i.available,
            i.reserved,
            i.stored,
            i.inTransit,
            i.delivered,
            <strong key="t">{i.total}</strong>,
          ])}
        />
      </Section>

      <div className="grid gap-5">
        <Section
          title="Warehouses"
          note="Cartons of all SKUs against site capacity"
        >
          <Table
            testId="warehouses"
            head={[
              "Site",
              "Available",
              "Reserved",
              "Stored",
              "Used",
              "Receiving",
            ]}
            rows={s.warehouses.map((w) => {
              const rows = s.stock.filter(
                (r) => r.warehouseId === w.locationId,
              );
              const sum = (f: (r: (typeof rows)[number]) => number) =>
                rows.reduce((n, r) => n + f(r), 0);
              const held = sum((r) => r.available + r.reserved + r.stored);
              return [
                name.get(w.locationId) ?? w.locationId,
                sum((r) => r.available),
                sum((r) => r.reserved),
                sum((r) => r.stored),
                `${held}/${w.capacityUnits} (${pct(held, w.capacityUnits)})`,
                w.receivingCloseMinute - w.receivingOpenMinute >= 1440
                  ? "24 h"
                  : `${at(w.receivingOpenMinute)}–${at(w.receivingCloseMinute)}`,
              ];
            })}
          />
        </Section>

        <Section
          title="Trucks"
          note="Load counts planned and in-transit shipments"
        >
          <Table
            testId="vehicles"
            head={["Truck", "Status", "Where", "Load", "Volume"]}
            rows={s.vehicles.map((v) => {
              const load = vehicleLoad(v.id);
              const p = positions.get(v.id);
              const road = p?.edgeId ? roads.get(p.edgeId) : undefined;
              const moving = p?.shipmentId != null;
              const arriving =
                p?.arriveMinute != null
                  ? `, arriving ${at(p.arriveMinute)}`
                  : "";
              const where = p?.hold
                ? `Holding at ${name.get(p.hold.nodeId) ?? p.hold.nodeId} until ${at(Math.ceil(p.hold.endMinute))}${p.hold.permitted ? "" : " (not a permitted stop)"}${arriving}`
                : p?.stranded && road
                  ? `Stranded on ${road.name}${arriving}`
                  : moving && road
                    ? `${road.name}${arriving}`
                    : `At ${name.get(p?.atNode ?? v.locationId) ?? v.locationId}`;
              const status = p?.hold
                ? "holding"
                : p?.stranded
                  ? "stranded"
                  : moving
                    ? "en-route"
                    : "idle";
              return [
                v.name,
                <Pill
                  key="s"
                  tone={
                    status === "en-route"
                      ? "sky"
                      : status === "idle"
                        ? "slate"
                        : "amber"
                  }
                >
                  {status}
                </Pill>,
                where,
                `${kg(load.grams)} / ${kg(v.capacityGrams)} (${pct(load.grams, v.capacityGrams)})`,
                `${load.litres.toLocaleString("en-IN")} / ${v.capacityLitres.toLocaleString("en-IN")} L`,
              ];
            })}
          />
        </Section>
      </div>

      <Section title="Orders and shipments">
        <Table
          testId="orders"
          head={[
            "Order",
            "Customer",
            "Cartons",
            "Window",
            "Deadline",
            "Late penalty",
            "Delivery",
            "Shipments",
          ]}
          rows={s.orders.map((o) => [
            <span key="o" className="font-medium">
              {o.id}{" "}
              {o.priority === "priority" && <Pill tone="amber">priority</Pill>}
            </span>,
            name.get(o.customerId) ?? o.customerId,
            `${o.quantity}${o.divisible ? "" : " (whole)"}`,
            `${at(o.earliestMinute)}–${at(o.deadlineMinute)}`,
            o.deadlineType,
            `${rupees(o.latePenaltyPaisePerHour)}/h`,
            (() => {
              const i = impactOf.get(o.id);
              if (!i) return "Not planned";
              const late = i.minutesLate > 0;
              return (
                <span
                  key="d"
                  className="flex items-center gap-1"
                  data-testid={`delivery-${o.id}`}
                  data-status={i.status}
                >
                  {i.delivered ? "Delivered" : "ETA"} {at(i.revisedEta)}
                  {i.delayMinutes > 0 && (
                    <span className="text-xs text-slate-500">
                      (planned {at(i.originalEta)})
                    </span>
                  )}
                  <Pill
                    tone={
                      i.status === "threatened"
                        ? "red"
                        : late
                          ? "amber"
                          : i.status === "delayed"
                            ? "amber"
                            : "emerald"
                    }
                  >
                    {i.status === "threatened"
                      ? `threatened · ${i.minutesLate} min late`
                      : late
                        ? `${i.minutesLate} min late`
                        : `${o.deadlineMinute - i.revisedEta} min spare`}
                  </Pill>
                </span>
              );
            })(),
            <span key="x" className="flex flex-wrap gap-1">
              {s.shipments
                .filter((x) => x.orderId === o.id)
                .map((x) => (
                  <Pill
                    key={x.id}
                    tone={
                      x.status === "delivered"
                        ? "emerald"
                        : x.status === "in-transit"
                          ? "sky"
                          : "slate"
                    }
                  >
                    {x.id}: {x.quantity} {short(x.originId)}→
                    {short(x.destinationId)} on {x.vehicleId} · {x.status}
                  </Pill>
                ))}
            </span>,
          ])}
        />
      </Section>
    </div>
  );
}
