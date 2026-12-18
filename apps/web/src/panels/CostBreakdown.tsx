import type {
  CostLine,
  NetworkSnapshot,
  Rate,
  RateCard,
} from "../../../../packages/contracts/src/index";
import {
  BASIS_LABEL,
  cardRates,
  lineDetail,
  money,
  rateInputs,
} from "../costs";

const BASIS_TONE: Record<Rate["basis"], string> = {
  sourced: "bg-emerald-100 text-emerald-800",
  derived: "bg-sky-100 text-sky-800",
  assumption: "bg-amber-100 text-amber-800",
  contract: "bg-amber-100 text-amber-800",
  unknown: "bg-rose-100 text-rose-800",
  test: "bg-slate-100 text-slate-700",
};

/** "Published figure" or "Assumption", coloured by how far to trust it. */
function BasisTag(props: { basis: Rate["basis"] }) {
  return (
    <span
      className={`rounded px-1.5 py-0.5 font-medium whitespace-nowrap ${BASIS_TONE[props.basis]}`}
    >
      {BASIS_LABEL[props.basis]}
    </span>
  );
}

/**
 * One plan's extra cost, line by line: what is counted, quantity × rate =
 * amount, and each input behind the rate, marked published or assumed.
 * Unknown rates stay unknown: they are listed, never guessed, and the total
 * says so.
 */
export function CostBreakdown(props: {
  lines: CostLine[];
  totalPaise: number;
  partial: boolean;
  card: RateCard;
  s: NetworkSnapshot;
  testId?: string;
}) {
  const { lines, card, s } = props;
  const rates = new Map(cardRates(card).map((r) => [r.key, r.rate]));
  const priced = lines.filter((l) => l.amountPaise !== null);
  const unpriced = lines.filter((l) => l.amountPaise === null);
  const customerOf = (orderId: string) => {
    const o = s.orders.find((x) => x.id === orderId);
    return s.locations.find((l) => l.id === o?.customerId)?.name ?? orderId;
  };
  return (
    <div data-testid={props.testId ?? "cost-breakdown"}>
      <p className="text-sm text-slate-600">
        Extra cost against the trip as dispatched. A minus sign is a cost this
        plan avoids.
      </p>
      <ul className="mt-2">
        {priced.map((l) => {
          const rate = rates.get(l.rateKey);
          const late = l.rateKey.startsWith("late-penalty:");
          const detail = lineDetail(l);
          return (
            <li
              key={`${l.rateKey}-${l.label}`}
              className="border-t border-slate-100 py-2.5"
              data-testid="cost-line"
            >
              <div className="flex justify-between gap-3">
                <span className="font-semibold">{l.label}</span>
                <span
                  className={`font-semibold whitespace-nowrap tabular-nums ${
                    l.amountPaise === null
                      ? "text-amber-700"
                      : l.amountPaise < 0
                        ? "text-emerald-700"
                        : ""
                  }`}
                >
                  {l.amountPaise === null
                    ? "not priced"
                    : l.amountPaise < 0
                      ? `− ${money(-l.amountPaise)}`
                      : money(l.amountPaise)}
                </span>
              </div>
              {detail && (
                <p className="mt-0.5 text-sm text-slate-600">
                  {l.quantity < 0 ? "Saves " : ""}
                  {detail}
                  {l.amountPaise !== null &&
                    ` = ${money(Math.abs(l.amountPaise))}`}
                </p>
              )}
              {late ? (
                <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-slate-500">
                  <BasisTag basis="contract" />
                  <span>
                    In {customerOf(l.rateKey.slice("late-penalty:".length))}
                    &apos;s order: {card.latePenalty.note}
                  </span>
                </p>
              ) : rate ? (
                <ul className="mt-1 grid gap-1 text-sm text-slate-500">
                  {rateInputs(l.rateKey, rate).map((input, i) => (
                    <li
                      key={input.text}
                      className="flex flex-wrap items-center gap-x-2 gap-y-1"
                      data-testid="cost-input"
                      data-basis={input.basis}
                    >
                      <BasisTag basis={input.basis} />
                      <span className="text-slate-700">{input.text}</span>
                      {input.derivation && (
                        <span data-testid="cost-derivation">
                          ({input.derivation})
                        </span>
                      )}
                      {input.source ? (
                        <a
                          href={input.source.url}
                          target="_blank"
                          rel="noreferrer"
                          className="text-sky-700 underline [overflow-wrap:anywhere]"
                        >
                          {input.source.title}
                        </a>
                      ) : i === 0 && !rate.sources.length ? (
                        <span>{rate.note}</span>
                      ) : null}
                      {input.source && input.more > 0 && (
                        <span>+{input.more} more</span>
                      )}
                    </li>
                  ))}
                </ul>
              ) : null}
            </li>
          );
        })}
        {unpriced.length > 0 && (
          <li
            className="border-t border-slate-100 py-2.5"
            data-testid="cost-unpriced"
          >
            <details>
              <summary className="flex cursor-pointer justify-between gap-3">
                <span className="font-semibold">
                  {unpriced.length} cost{unpriced.length > 1 ? "s" : ""} not
                  priced yet
                </span>
                <span className="font-semibold whitespace-nowrap text-amber-700">
                  unknown
                </span>
              </summary>
              <p className="mt-1 text-sm text-slate-600">
                No published rate was found, so these are left out of the total
                rather than guessed.
              </p>
              <ul className="mt-1 text-sm">
                {unpriced.map((l) => (
                  <li
                    key={`${l.rateKey}-${l.label}`}
                    className="mt-1.5"
                    data-testid="cost-line"
                  >
                    <b>{l.label}</b>: {lineDetail(l)}.{" "}
                    <span className="text-slate-500">
                      {rates.get(l.rateKey)?.note}
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          </li>
        )}
        {!lines.length && (
          <li className="border-t border-slate-100 py-2.5">No extra cost.</li>
        )}
        <li className="flex justify-between gap-3 border-t-2 border-ink pt-2.5 font-bold">
          <span>Extra cost</span>
          <span className="tabular-nums" data-testid="cost-total">
            {money(props.totalPaise)}
            {props.partial ? " + not priced" : ""}
          </span>
        </li>
      </ul>
      {props.partial && (
        <p className="mt-2 text-sm text-slate-500">
          Lines marked &quot;not priced&quot; have no published rate yet: they
          are shown as unknown rather than guessed, so the real total is higher.
        </p>
      )}
    </div>
  );
}
