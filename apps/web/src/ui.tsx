import type { TripNow } from "./places";
import type { ReactNode } from "react";
import type { OrderImpact } from "../../../packages/engine/src/index";
import { hrefFor, type Route } from "./router";

/** Shared building blocks: light page, white cards, one colour per meaning. */

export function Card(props: {
  children: ReactNode;
  className?: string;
  tone?: "plain" | "risk" | "ok";
  testId?: string;
  label?: string;
}) {
  const tone =
    props.tone === "risk"
      ? "border-rose-200 bg-rose-50"
      : props.tone === "ok"
        ? "border-emerald-200 bg-emerald-50"
        : "border-line bg-white";
  return (
    <section
      className={`min-w-0 rounded-2xl border p-5 ${tone} ${props.className ?? ""}`}
      data-testid={props.testId}
      aria-label={props.label}
    >
      {props.children}
    </section>
  );
}

export function Label(props: { children: ReactNode; className?: string }) {
  return (
    <p
      className={`text-xs font-bold tracking-wide text-slate-500 uppercase ${props.className ?? ""}`}
    >
      {props.children}
    </p>
  );
}

export type Tone = "ok" | "bad" | "info" | "warn" | "muted";
const BADGE: Record<Tone, string> = {
  ok: "bg-emerald-100 text-emerald-800",
  bad: "bg-rose-100 text-rose-800",
  info: "bg-indigo-100 text-indigo-800",
  warn: "bg-amber-100 text-amber-800",
  muted: "bg-slate-100 text-slate-600",
};

export function Badge(props: { tone: Tone; children: ReactNode }) {
  return (
    <span
      className={`rounded-full px-2.5 py-0.5 text-sm font-semibold whitespace-nowrap ${BADGE[props.tone]}`}
    >
      {props.children}
    </span>
  );
}

type Kind = "primary" | "secondary" | "danger" | "success";
const BUTTON: Record<Kind, string> = {
  primary: "bg-ink text-white hover:bg-slate-800",
  secondary: "border border-slate-300 bg-white text-ink hover:bg-slate-50",
  danger: "bg-rose-600 text-white hover:bg-rose-700",
  success: "bg-emerald-600 text-white hover:bg-emerald-700",
};
export const buttonClass = (kind: Kind = "primary") =>
  `inline-flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-xl px-5 text-sm font-semibold no-underline transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${BUTTON[kind]}`;

export function Button(props: {
  kind?: Kind;
  onClick?: () => void;
  disabled?: boolean;
  children: ReactNode;
  testId?: string;
  className?: string;
}) {
  return (
    <button
      type="button"
      className={`${buttonClass(props.kind)} ${props.className ?? ""}`}
      onClick={props.onClick}
      disabled={props.disabled}
      data-testid={props.testId}
    >
      {props.children}
    </button>
  );
}

export function LinkButton(props: {
  kind?: Kind;
  to: Route;
  children: ReactNode;
  testId?: string;
}) {
  return (
    <a
      href={hrefFor(props.to)}
      className={buttonClass(props.kind)}
      data-testid={props.testId}
    >
      {props.children}
    </a>
  );
}

export function Logo() {
  return (
    <svg width="28" height="28" viewBox="0 0 32 32" aria-hidden="true">
      <rect width="32" height="32" rx="8" fill="#0f172a" />
      <path
        d="M16 6v20M7.3 11l17.4 10M7.3 21l17.4-10"
        stroke="#fff"
        strokeWidth="2.6"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** The five steps, in order. The bar shows where you are; it is not a menu. */
export const STEPS = [
  "Start",
  "Choose the day",
  "See the situation",
  "Choose a fix",
  "Track delivery",
] as const;

/** The bar on every screen: the name, where you are in the five steps, and the clock. */
export function TopBar(props: { step: number; clock?: ReactNode }) {
  return (
    <header className="border-b border-line bg-white">
      <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-x-7 gap-y-3 px-4 py-3 sm:px-8">
        <a
          href={hrefFor("overview")}
          className="flex items-center gap-2.5 text-ink no-underline"
        >
          <Logo />
          <span className="font-display text-lg font-bold">FrostRoute</span>
        </a>
        <ol
          className="order-3 flex w-full gap-2 sm:order-none sm:max-w-[560px] sm:flex-1"
          aria-label={`Step ${props.step} of ${STEPS.length}: ${STEPS[props.step - 1]}`}
          data-testid="steps"
          data-step={props.step}
        >
          {STEPS.map((label, i) => (
            <li
              key={label}
              className="min-w-0 flex-1"
              aria-current={i === props.step - 1 ? "step" : undefined}
            >
              <div
                className={`h-1.5 rounded-full ${i < props.step ? "bg-ink" : "bg-line"}`}
              />
              <p
                className={`mt-1.5 hidden truncate text-[11px] sm:block ${
                  i === props.step - 1
                    ? "font-bold text-ink"
                    : "font-medium text-slate-500"
                }`}
              >
                {label}
              </p>
            </li>
          ))}
        </ol>
        <p className="text-sm font-semibold text-slate-600 sm:hidden">
          Step {props.step} of {STEPS.length} · {STEPS[props.step - 1]}
        </p>
        <div className="flex items-center gap-3">{props.clock}</div>
      </div>
    </header>
  );
}

/** The bar pinned to the bottom of the screen: what is chosen, and the one next step. */
export function ActionBar(props: { children: ReactNode; testId?: string }) {
  return (
    <div
      className="sticky bottom-0 z-20 border-t border-line bg-white/95 shadow-[0_-8px_24px_rgba(15,23,42,0.06)] backdrop-blur"
      data-testid={props.testId ?? "action-bar"}
    >
      <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-8">
        {props.children}
      </div>
    </div>
  );
}

/** A big primary action, the same shape on every screen. */
export const bigButton = (tone: "ink" | "red" | "green" = "ink") =>
  `inline-flex min-h-13 cursor-pointer items-center justify-center gap-2 rounded-2xl px-7 text-base font-bold whitespace-nowrap text-white no-underline disabled:cursor-not-allowed disabled:opacity-50 ${
    tone === "red"
      ? "bg-rose-600 hover:bg-rose-700"
      : tone === "green"
        ? "bg-emerald-600 hover:bg-emerald-700"
        : "bg-ink hover:bg-slate-800"
  }`;

/**
 * One quiet fold at the bottom of a screen for anyone who wants to check the
 * workings: data sources, receipts, request IDs, ranking rules, event log.
 */
export function TechDetails(props: { children: ReactNode }) {
  return (
    <details className="mt-8" data-testid="technical-details">
      <summary className="cursor-pointer text-sm text-slate-500">
        How this works
      </summary>
      <div className="mt-4 grid min-w-0 gap-4">
        <p className="text-sm text-slate-600" data-testid="carton-definition">
          1 carton = one pack of 10 thermal blankets, 12 kg, 60 L.
        </p>
        {props.children}
      </div>
    </details>
  );
}

const pct = (minute: number, horizon: number) =>
  `${Math.max(0, Math.min(100, (minute / horizon) * 100))}%`;

/**
 * Planned arrival, the deadline and the arrival now, on one line, scaled to
 * the stretch of day between them so the gap reads at a glance.
 */
export function DeadlineLine(props: {
  impact: OrderImpact;
  at: (minute: number) => string;
}) {
  const i = props.impact;
  const times = [i.originalEta, i.deadlineMinute, i.revisedEta];
  const lo = Math.min(...times) - 60;
  const hi = Math.max(...times) + 60;
  const x = (m: number) => pct(m - lo, hi - lo);
  const hhmm = (m: number) => props.at(m).replace(/ .*$/, "");
  const late = i.minutesLate > 0;
  return (
    <div className="relative mt-5 h-16" data-testid="deadline-line">
      <div className="absolute inset-x-0 top-6 h-2 rounded-full bg-rose-100" />
      <div
        className="absolute top-[18px] size-5 -translate-x-1/2 rounded-full border-4 border-blue-600 bg-white"
        style={{ left: x(i.originalEta) }}
      />
      <p
        className="absolute top-11 -translate-x-1/2 text-sm whitespace-nowrap text-blue-700"
        style={{ left: x(i.originalEta) }}
      >
        planned {hhmm(i.originalEta)}
      </p>
      <div
        className="absolute top-2 h-9 w-1 -translate-x-1/2 rounded bg-ink"
        style={{ left: x(i.deadlineMinute) }}
      />
      <p
        className="absolute -top-3 -translate-x-1/2 text-sm font-bold whitespace-nowrap"
        style={{ left: x(i.deadlineMinute) }}
      >
        deadline {hhmm(i.deadlineMinute)}
      </p>
      {i.revisedEta !== i.originalEta && (
        <>
          <div
            className={`absolute top-4 size-6 -translate-x-1/2 rounded-full ${late ? "bg-rose-600" : "bg-amber-500"}`}
            style={{ left: x(i.revisedEta) }}
          />
          <p
            className={`absolute top-11 -translate-x-1/2 text-sm font-bold whitespace-nowrap ${late ? "text-rose-700" : "text-amber-700"}`}
            style={{ left: x(i.revisedEta) }}
          >
            now {hhmm(i.revisedEta)}
          </p>
        </>
      )}
    </div>
  );
}

/** A trip's live reading: what the truck is doing, distance, next stop. */
export function TripReadout(props: {
  trip: TripNow;
  hhmm: (minute: number) => string;
  compact?: boolean;
}) {
  const { trip } = props;
  const share = trip.kmTotal > 0 ? trip.kmDone / trip.kmTotal : 0;
  const dot =
    trip.status === "driving"
      ? "bg-emerald-500"
      : trip.status === "slowed"
        ? "bg-amber-500"
        : trip.status === "held" || trip.status === "stranded"
          ? "bg-rose-500"
          : "bg-slate-400";
  return (
    <div
      className={props.compact ? "mt-2" : ""}
      data-testid="trip-readout"
      data-status={trip.status}
    >
      <p className="flex items-center gap-2 font-semibold">
        <span className={`size-2.5 flex-none rounded-full ${dot}`} />
        {trip.label}
      </p>
      <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-slate-200">
        <div
          className="h-full rounded-full bg-blue-600"
          style={{ width: `${Math.round(share * 100)}%` }}
        />
      </div>
      <p className="mt-1 flex flex-wrap justify-between gap-x-3 text-sm text-slate-600 tabular-nums">
        <span>
          {Math.round(trip.kmDone)} of {Math.round(trip.kmTotal)} km
        </span>
        {trip.next && (
          <span>
            Next: {trip.next.name} at {props.hhmm(trip.next.minute)}
          </span>
        )}
      </p>
    </div>
  );
}
