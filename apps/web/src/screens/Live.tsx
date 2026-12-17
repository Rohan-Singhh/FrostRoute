import type { ReactNode } from "react";
import type {
  InventorySummary,
  NetworkSnapshot,
  RunView,
} from "../../../../packages/contracts/src/index";
import type { OrderImpact } from "../../../../packages/engine/src/index";
import { duration } from "../costs";
import { clockAt } from "../format";
import { truckRole } from "../places";
import { orderLines, situation } from "../story";
import { Badge, Button, Card, Label, LinkButton } from "../ui";

const TRUCK_COLOUR = ["bg-amber-500", "bg-slate-500", "bg-blue-600"];

/** Where the arrival times come from, beside the numbers they explain. */
function EstimateNote({ s }: { s: NetworkSnapshot }) {
  const speeds = s.roads.speedsKmh;
  return (
    <details className="text-xs text-slate-600" data-testid="estimate-note">
      <summary className="cursor-pointer text-slate-500 underline decoration-dotted">
        Arrival times are estimates · how?
      </summary>
      <p className="mt-1">
        {s.roads.source}
        {speeds &&
          ` Assumed speeds: expressway ${speeds.expressway} km/h, national highway ${speeds.highway}, state road ${speeds.state}, town and city streets ${speeds.city}.`}{" "}
        Fog is simulated, not weather data.
      </p>
    </details>
  );
}

/** A closed-by-default section for detail a first-time visitor can skip. */
export function Fold(props: {
  title: string;
  testId: string;
  children: ReactNode;
}) {
  return (
    <details className="group" data-testid={props.testId}>
      <summary className="cursor-pointer rounded-2xl border border-line bg-white px-5 py-3.5 text-sm font-semibold select-none">
        {props.title}
      </summary>
      <div className="mt-3 grid min-w-0 gap-4">{props.children}</div>
    </details>
  );
}

/**
 * The third screen: the day as it happens. What is at risk and why on the
 * left, the map and the stock on the right, the history and details below.
 */
export function Live(props: {
  run: RunView;
  live: NetworkSnapshot;
  impacts: OrderImpact[];
  inventory: InventorySummary[];
  minute: number;
  plansBusy: boolean;
  onOpenPlans: () => void;
  map: ReactNode;
  eventLog: ReactNode;
  fogPanel: ReactNode;
  details: ReactNode;
}) {
  const { run, live, impacts } = props;
  const at = (m: number) => clockAt(m, run.clockStartLabel);
  const lines = orderLines(live, impacts);
  const head = lines[0];
  const headline = situation(head, at);
  const atRisk = impacts.filter((i) => i.status === "threatened").length;
  const name = (id: string) =>
    live.locations.find((l) => l.id === id)?.name ?? id;

  return (
    <main className="mx-auto max-w-[1440px] px-4 py-5 sm:px-8">
      <div className="flex flex-wrap gap-5">
        <div className="flex min-w-0 flex-[1_1_340px] flex-col gap-4 lg:max-w-[440px]">
          {head && head.tone === "bad" && !head.impact.delivered ? (
            <Card tone="risk" testId="at-risk" label="Delivery at risk">
              <Label className="text-rose-800">Delivery at risk</Label>
              <p className="font-display mt-1.5 text-xl font-semibold">
                {name(
                  live.orders.find((o) => o.id === head.orderId)?.customerId ??
                    "",
                )}
              </p>
              <p className="text-sm text-slate-600">
                {head.what.replace(/ for .*$/, "")} · {head.impact.deadlineType}{" "}
                deadline {at(head.impact.deadlineMinute)}
              </p>
              <p className="mt-3 flex items-baseline gap-2">
                <span
                  className="font-display text-5xl leading-none font-bold text-rose-700"
                  data-testid="minutes-late"
                >
                  {duration(head.impact.minutesLate)}
                </span>
                <span className="text-rose-800">late</span>
              </p>
              <p
                className="mt-2 text-sm text-slate-600"
                data-testid="situation"
              >
                {headline.text}
              </p>
              <div className="mt-4">
                <Button
                  kind="danger"
                  disabled={props.plansBusy}
                  onClick={props.onOpenPlans}
                  testId="open-plans"
                >
                  {props.plansBusy
                    ? "Working out plans…"
                    : `See recovery plans${atRisk > 1 ? ` for ${atRisk} orders` : ""} →`}
                </Button>
              </div>
            </Card>
          ) : (
            <Card
              tone={headline.tone === "warn" ? "plain" : "ok"}
              testId="all-clear"
            >
              <Label
                className={
                  headline.tone === "warn"
                    ? "text-amber-700"
                    : "text-emerald-800"
                }
              >
                {headline.tone === "warn" ? "Delayed, still on time" : "Status"}
              </Label>
              <p className="mt-1.5 text-base" data-testid="situation">
                {headline.text}
              </p>
              <div className="mt-4 flex flex-wrap gap-2">
                <LinkButton to="scenario" kind="secondary">
                  Add fog
                </LinkButton>
              </div>
            </Card>
          )}
          <EstimateNote s={live} />

          {lines.length > 1 && (
            <Card>
              <Label>Other orders</Label>
              <ul className="mt-2.5 grid gap-3" data-testid="impacts">
                {lines.slice(1).map((l) => (
                  <li
                    key={l.orderId}
                    className="flex items-center justify-between gap-3"
                    data-testid={`impact-${l.orderId}`}
                    data-status={l.impact.status}
                  >
                    <div className="min-w-0">
                      <p className="font-semibold">
                        {name(
                          live.orders.find((o) => o.id === l.orderId)
                            ?.customerId ?? "",
                        )}
                      </p>
                      <p className="text-sm text-slate-600">
                        {l.what.replace(/ for .*$/, "")} ·{" "}
                        {l.impact.delivered ? "arrived" : "ETA"}{" "}
                        {at(l.impact.revisedEta)}
                      </p>
                    </div>
                    {l.impact.minutesLate > 0 ? (
                      <Badge tone="bad">
                        {duration(l.impact.minutesLate)} late
                      </Badge>
                    ) : (
                      <Badge tone="ok">
                        {duration(
                          l.impact.deadlineMinute - l.impact.revisedEta,
                        )}{" "}
                        spare
                      </Badge>
                    )}
                  </li>
                ))}
              </ul>
            </Card>
          )}

          <Card>
            <Label>Trucks</Label>
            <ul className="mt-2.5 grid gap-2.5 text-sm" data-testid="trucks">
              {live.vehicles.map((v, i) => (
                <li
                  key={v.id}
                  className="flex items-center gap-2.5"
                  data-testid={`truck-${v.id}`}
                >
                  <span
                    className={`flex size-7 flex-none items-center justify-center rounded-full text-[10px] font-bold text-white ${TRUCK_COLOUR[i % 3]}`}
                  >
                    {v.id.replace("TRK-", "T")}
                  </span>
                  <span>
                    <span className="font-semibold">{v.name}</span>{" "}
                    <span className="text-slate-600">
                      {truckRole(live, v.id, at)}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          </Card>
        </div>

        <div className="flex min-w-0 flex-[999_1_560px] flex-col gap-4">
          {props.map}
          <div className="grid grid-cols-[repeat(auto-fit,minmax(170px,1fr))] gap-3">
            {live.warehouses.map((w) => {
              const rows = live.stock.filter(
                (r) => r.warehouseId === w.locationId,
              );
              const sum = (f: (r: (typeof rows)[number]) => number) =>
                rows.reduce((n, r) => n + f(r), 0);
              const reserved = sum((r) => r.reserved);
              const stored = sum((r) => r.stored);
              return (
                <div
                  key={w.locationId}
                  className="rounded-2xl border border-line bg-white p-3.5"
                  data-testid={`stock-${w.locationId}`}
                >
                  <p className="text-xs text-slate-500">{name(w.locationId)}</p>
                  <p className="text-2xl font-bold tabular-nums">
                    {sum((r) => r.available)}
                  </p>
                  <p className="text-xs text-slate-600">
                    on the shelf
                    {reserved ? ` · ${reserved} set aside` : ""}
                    {stored ? ` · ${stored} stored` : ""}
                  </p>
                </div>
              );
            })}
            <div className="rounded-2xl border border-line bg-white p-3.5">
              <p className="text-xs text-slate-500">In the network</p>
              <p className="text-2xl font-bold tabular-nums">
                {props.inventory[0]?.total ?? 0}
              </p>
              <p className="text-xs text-slate-600">units · never changes</p>
            </div>
          </div>
        </div>
      </div>

      <div className="mt-5 grid min-w-0 gap-4">
        {props.eventLog}
        <Fold testId="advanced-fog" title="Add or change fog">
          {props.fogPanel}
        </Fold>
        <Fold
          testId="network-details"
          title="Network details: stock ledger, warehouses, trucks, orders and shipments"
        >
          {props.details}
        </Fold>
      </div>
    </main>
  );
}
