import type { ReactNode } from "react";
import type {
  NetworkSnapshot,
  RunView,
} from "../../../../packages/contracts/src/index";
import type { OrderImpact } from "../../../../packages/engine/src/index";
import { duration, money } from "../costs";
import { clockAt } from "../format";
import { onArrivalText, shortId } from "../plans";
import { TechDetails, bigButton } from "../ui";

function Step(props: { when: string; text: string; done?: boolean }) {
  return (
    <li className="flex gap-3.5">
      <span className="flex flex-col items-center">
        <span
          className={`mt-1 size-4 rounded-full ${props.done ? "bg-emerald-600" : "border-[3px] border-slate-300 bg-white"}`}
        />
        <span className="mt-1 w-0.5 flex-1 bg-line" />
      </span>
      <span className="pb-4">
        <span className="block text-sm font-semibold text-slate-500">
          {props.when}
        </span>
        <span className="block text-base">{props.text}</span>
      </span>
    </li>
  );
}

/**
 * Step 5: the outcome in one sentence, what happens next, and two ways on.
 * The receipt and the decision log are in the technical fold.
 */
export function Decisions(props: {
  run: RunView;
  live: NetworkSnapshot;
  impacts: OrderImpact[];
  minute: number;
  onWatch: () => void;
  onStartOver: () => void;
  busy: boolean;
  log: ReactNode;
}) {
  const { run, live } = props;
  const at = (m: number) => clockAt(m, run.clockStartLabel);
  const hhmm = (m: number) => at(m).replace(/ .*$/, "");
  const r = run.receipts[run.receipts.length - 1];
  const customer = (orderId: string) => {
    const id = live.orders.find((o) => o.id === orderId)?.customerId ?? "";
    return live.locations.find((l) => l.id === id)?.name ?? id;
  };
  const place = (id: string) =>
    live.locations.find((l) => l.id === id)?.name ?? id;
  // Stock the plan set aside for the order, in plain words.
  const setAside = (r?.stock ?? [])
    .map((row) => ({
      warehouseId: row.warehouseId,
      units: row.after.reserved - row.before.reserved,
    }))
    .filter((x) => x.units > 0);
  const chosen = !r
    ? ""
    : r.strategy === "wait"
      ? "Wait for the road to open"
      : r.strategy === "detour"
        ? "Take another road"
        : r.strategy === "pickup"
          ? "Hand over to a passing truck"
          : r.strategy === "split"
            ? "Split between two warehouses"
            : setAside.length === 1
              ? `Send from ${place(setAside[0]!.warehouseId)} instead`
              : "Send from another warehouse";
  const late = r ? Math.max(0, ...r.arrivals.map((a) => a.minutesLate)) : 0;
  const first = r?.arrivals[0];

  return (
    <main className="mx-auto max-w-[900px] px-4 py-10 sm:px-8">
      <div className="text-center">
        <svg
          width="76"
          height="76"
          viewBox="0 0 36 36"
          className="mx-auto"
          aria-hidden="true"
        >
          <circle cx="18" cy="18" r="18" fill={late ? "#d97706" : "#059669"} />
          <path
            d="M10 18.5l5.5 5.5L26 13"
            stroke="#fff"
            strokeWidth="3"
            fill="none"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
        <h1
          className="font-display mt-4 text-3xl leading-tight font-bold tracking-tight sm:text-[42px]"
          data-testid="latest-approval"
        >
          {r && first
            ? `Done. ${customer(first.orderId)} gets its order at ${hhmm(first.eta)}, ${first.minutesLate ? `${duration(first.minutesLate)} late` : "on time"}.`
            : props.impacts.every((i) => i.delivered)
              ? "Done. Every delivery arrived."
              : "No fix approved yet."}
        </h1>
        {r && (
          <p className="mt-3 text-lg text-slate-600">
            You chose: {chosen} · extra cost {money(r.totalPaise)}
            {r.partial ? " + costs not priced yet" : ""}
          </p>
        )}
      </div>

      {r && (
        <section className="mt-8 rounded-2xl border border-line bg-white p-6">
          <p className="mb-4 text-xs font-bold tracking-wide text-slate-500 uppercase">
            What happens next
          </p>
          <ol data-testid="next-steps">
            {setAside.map((x) => (
              <Step
                key={x.warehouseId}
                when={`${hhmm(r.minute)} · done`}
                text={`${x.units} cartons set aside at ${place(x.warehouseId)}`}
                done
              />
            ))}
            {r.arrivals.map((a) => (
              <Step
                key={a.orderId}
                when={hhmm(a.eta)}
                text={`${customer(a.orderId)} receives its order${a.minutesLate ? `, ${duration(a.minutesLate)} late` : ", on time"}`}
                done={a.eta <= props.minute}
              />
            ))}
            {r.onArrival.map((m) => (
              <Step
                key={`${m.warehouseId}-${m.to}`}
                when="on arrival"
                text={onArrivalText(live, r, m)}
              />
            ))}
          </ol>
        </section>
      )}

      <div className="mt-7 flex flex-wrap justify-center gap-3">
        <button
          type="button"
          className={bigButton()}
          onClick={props.onWatch}
          data-testid="watch"
        >
          Watch it happen →
        </button>
        <button
          type="button"
          className="min-h-13 cursor-pointer rounded-2xl border border-slate-300 bg-white px-6 font-semibold disabled:opacity-50"
          disabled={props.busy}
          onClick={props.onStartOver}
          data-testid="start-over"
        >
          Start over
        </button>
      </div>
      {r && (
        <p className="mt-5 text-center text-sm text-slate-500">
          Saved with receipt {shortId(r.receiptId)} · safe to retry: it is never
          applied twice
        </p>
      )}
      <TechDetails>{props.log}</TechDetails>
    </main>
  );
}
