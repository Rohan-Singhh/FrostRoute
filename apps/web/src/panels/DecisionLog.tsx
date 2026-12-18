import type {
  ApprovalReceipt,
  NetworkSnapshot,
  Rejection,
  RunView,
} from "../../../../packages/contracts/src/index";
import { duration, money } from "../costs";
import { onArrivalText, receiptStockText, shortId } from "../plans";
import { Badge } from "../ui";

/** An approval the server refused. Nothing was saved, so only this browser knows of it. */
export interface RefusedAttempt {
  key: string;
  /** Simulation minute shown when it was refused. */
  minute: number;
  title: string;
  requestId: string;
  message: string;
  reasons: Rejection[];
}

const lateText = (minutes: number) =>
  minutes > 0 ? `${duration(minutes)} late` : "on time";

function Receipt(props: {
  receipt: ApprovalReceipt;
  run: RunView;
  s: NetworkSnapshot;
  what: (orderId: string) => string;
  at: (minute: number) => string;
}) {
  const { receipt: r, s, at } = props;
  const cost = `${money(r.totalPaise)}${r.partial ? " plus unknown costs" : ""}`;
  return (
    <li
      className="grid min-w-0 gap-1 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm"
      data-testid="receipt"
      data-receipt={r.receiptId}
    >
      <p className="flex flex-wrap items-center gap-2">
        <span className="text-slate-500 tabular-nums">{at(r.minute)}</span>
        <Badge tone="ok">Approved</Badge>
        <span className="font-medium">{r.title}</span>
      </p>
      <ul className="list-disc pl-5 text-xs text-slate-700">
        {r.arrivals.map((a) => (
          <li key={a.orderId}>
            {props.what(a.orderId)}: arrives {at(a.eta)},{" "}
            {lateText(a.minutesLate)}.
          </li>
        ))}
        {r.stock.length > 0 && (
          <li>
            Set aside now (cartons move only when a truck loads or arrives):{" "}
            {r.stock.map((row) => receiptStockText(s, row)).join("; ")}.
          </li>
        )}
        {r.onArrival.map((m) => (
          <li key={`${m.warehouseId}-${m.to}`}>{onArrivalText(s, r, m)}</li>
        ))}
        <li>
          Extra cost {cost}
          {r.proposedTotalPaise !== r.totalPaise &&
            ` (${money(r.proposedTotalPaise)} when the plans were worked out at ${at(r.proposalMinute)}; checked again when approved)`}
          .
        </li>
      </ul>
      <p className="text-xs text-slate-500 [overflow-wrap:anywhere]">
        Receipt <code>{r.receiptId}</code> · request <code>{r.requestId}</code>{" "}
        · plans from request <code>{r.proposalRequestId}</code> (plan set{" "}
        <code>{shortId(r.planId)}</code>) · state version{" "}
        {r.stateVersion.before} → {r.stateVersion.after} · saved with the change
        in one transaction, as item <code>RECEIPT#&lt;receipt&gt;</code> under{" "}
        <code>RUN#{props.run.runId}</code>
      </p>
    </li>
  );
}

/**
 * The dispatcher's decisions: every approved plan's receipt, as saved with
 * the change it records, and approvals the server refused in this browser.
 * The request IDs match the API's log lines for those requests.
 */
export function DecisionLog(props: {
  run: RunView;
  s: NetworkSnapshot;
  refused: RefusedAttempt[];
  what: (orderId: string) => string;
  at: (minute: number) => string;
}) {
  const receipts = [...props.run.receipts].reverse();
  const refused = [...props.refused].reverse();
  return (
    <section
      className="min-w-0 rounded-2xl border border-line bg-white p-5"
      data-testid="decision-log"
    >
      <h2 className="font-display text-xl font-semibold">Decision log</h2>
      <p className="mt-1 max-w-3xl text-xs text-slate-600">
        Approving a plan saves its changes, a receipt and an entry in the event
        log in one step: all of it is saved, or none of it. Each request ID
        matches the server&apos;s log line for that request.
      </p>
      {receipts.length === 0 && refused.length === 0 && (
        <p className="mt-2 text-sm text-slate-500">
          No plan approved yet. Compare recovery plans when an order is at risk,
          then approve one.
        </p>
      )}
      {receipts.length > 0 && (
        <ol className="mt-3 grid gap-2">
          {receipts.map((r) => (
            <Receipt
              key={r.receiptId}
              receipt={r}
              run={props.run}
              s={props.s}
              what={props.what}
              at={props.at}
            />
          ))}
        </ol>
      )}
      {refused.length > 0 && (
        <div className="mt-3">
          <p className="text-xs text-slate-600">
            Refused approvals in this browser. Nothing was saved for them, so
            they are not stored with the run.
          </p>
          <ol className="mt-2 grid gap-2">
            {refused.map((a) => (
              <li
                key={a.key}
                className="grid min-w-0 gap-1 rounded-xl border border-red-200 bg-red-50 p-3 text-sm"
                data-testid="refused"
              >
                <p className="flex flex-wrap items-center gap-2">
                  <span className="text-slate-500 tabular-nums">
                    {props.at(a.minute)}
                  </span>
                  <Badge tone="bad">Refused</Badge>
                  <span className="font-medium">{a.title}</span>
                </p>
                <p className="text-xs text-slate-700">{a.message}</p>
                {a.reasons.length > 0 && (
                  <ul className="list-disc pl-5 text-xs text-red-900">
                    {a.reasons.map((r) => (
                      <li key={r.message}>{r.message}</li>
                    ))}
                  </ul>
                )}
                <p className="text-xs text-slate-500 [overflow-wrap:anywhere]">
                  Request <code>{a.requestId}</code>
                </p>
              </li>
            ))}
          </ol>
        </div>
      )}
    </section>
  );
}
