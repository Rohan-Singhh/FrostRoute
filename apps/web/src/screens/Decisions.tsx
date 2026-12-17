import type { ReactNode } from "react";
import type {
  NetworkSnapshot,
  RunView,
} from "../../../../packages/contracts/src/index";
import { duration, money } from "../costs";
import { clockAt } from "../format";
import { onArrivalText, receiptStockText, shortId } from "../plans";
import { Card, Label, LinkButton } from "../ui";

/**
 * The last screen: the latest approved plan in plain words, what happens
 * next, its receipt, and the full log of decisions below.
 */
export function Decisions(props: {
  run: RunView;
  live: NetworkSnapshot;
  what: (orderId: string) => string;
  log: ReactNode;
}) {
  const { run, live } = props;
  const at = (m: number) => clockAt(m, run.clockStartLabel);
  const r = run.receipts[run.receipts.length - 1];
  const worst = r ? Math.max(0, ...r.arrivals.map((a) => a.minutesLate)) : 0;
  const lastEta = r ? Math.max(...r.arrivals.map((a) => a.eta)) : 0;

  return (
    <main className="mx-auto max-w-[1000px] px-4 py-10 sm:px-8">
      {r ? (
        <>
          <Card tone={worst > 0 ? "plain" : "ok"} testId="latest-approval">
            <div className="flex items-center gap-3">
              <svg
                width="36"
                height="36"
                viewBox="0 0 36 36"
                aria-hidden="true"
              >
                <circle cx="18" cy="18" r="18" fill="#059669" />
                <path
                  d="M10 18.5l5.5 5.5L26 13"
                  stroke="#fff"
                  strokeWidth="3"
                  fill="none"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              <Label className="text-emerald-800">
                Plan approved at {at(r.minute)}
              </Label>
            </div>
            <h1 className="font-display mt-3 text-3xl font-bold tracking-tight">
              {r.arrivals.length === 1
                ? `${props.what(r.arrivals[0]!.orderId)}: arriving ${at(lastEta)}, ${worst > 0 ? `${duration(worst)} late` : "on time"}.`
                : `${r.arrivals.length} orders re-planned; the last arrives ${at(lastEta)}.`}
            </h1>
            <p className="mt-2 text-slate-600">{r.title}.</p>
          </Card>

          <div className="mt-4 flex flex-wrap gap-4">
            <Card className="flex-[1_1_380px]">
              <Label>What happens next</Label>
              <ol className="mt-3 grid gap-3 text-sm" data-testid="next-steps">
                {r.stock.length > 0 && (
                  <li>
                    <span className="font-semibold">Now:</span> set aside{" "}
                    {r.stock
                      .map((row) => receiptStockText(live, row))
                      .join("; ")}
                    . Units move only when a truck loads or arrives.
                  </li>
                )}
                {r.arrivals.map((a) => (
                  <li key={a.orderId}>
                    <span className="font-semibold">{at(a.eta)}:</span>{" "}
                    {props.what(a.orderId)} arrives,{" "}
                    {a.minutesLate > 0
                      ? `${duration(a.minutesLate)} late`
                      : "on time"}
                    .
                  </li>
                ))}
                {r.onArrival.map((m) => (
                  <li key={`${m.warehouseId}-${m.to}`}>
                    <span className="font-semibold">On arrival:</span>{" "}
                    {onArrivalText(live, r, m)}
                  </li>
                ))}
              </ol>
            </Card>
            <Card className="flex-[1_1_300px]">
              <Label>Receipt</Label>
              <dl className="mt-3 grid gap-1.5 text-sm">
                {[
                  ["Receipt", <code key="r">{shortId(r.receiptId)}</code>],
                  ["Request", <code key="q">{shortId(r.requestId)}</code>],
                  [
                    "State version",
                    `${r.stateVersion.before} → ${r.stateVersion.after}`,
                  ],
                  [
                    "Extra cost",
                    `${money(r.totalPaise)}${r.partial ? " + unknown" : ""}`,
                  ],
                ].map(([k, v]) => (
                  <div key={String(k)} className="flex justify-between gap-3">
                    <dt className="text-slate-500">{k}</dt>
                    <dd className="text-right">{v}</dd>
                  </div>
                ))}
              </dl>
              <p className="mt-3 text-xs leading-relaxed text-slate-500">
                The change, this receipt and the log entry were saved together
                in one DynamoDB transaction. Retrying the same approval returns
                this same receipt.
              </p>
            </Card>
          </div>
        </>
      ) : (
        <Card>
          <h1 className="font-display text-3xl font-bold">
            No plan approved yet
          </h1>
          <p className="mt-2 text-slate-600">
            When fog puts an order at risk, compare the recovery plans and
            approve one. Its receipt appears here.
          </p>
        </Card>
      )}

      <div className="mt-5 flex flex-wrap gap-3">
        <LinkButton to="live">Watch it happen →</LinkButton>
        <LinkButton to="plans" kind="secondary">
          Back to plans
        </LinkButton>
      </div>
      <div className="mt-6">{props.log}</div>
    </main>
  );
}
