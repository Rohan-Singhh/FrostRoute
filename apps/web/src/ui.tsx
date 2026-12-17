import type { ReactNode } from "react";
import type { Disruption } from "../../../packages/contracts/src/index";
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
      className={`rounded-full px-2.5 py-0.5 text-xs font-semibold whitespace-nowrap ${BADGE[props.tone]}`}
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

const NAV: { route: Route; label: string; needsRun: boolean }[] = [
  { route: "overview", label: "Overview", needsRun: false },
  { route: "scenario", label: "Fog", needsRun: true },
  { route: "live", label: "Live", needsRun: true },
  { route: "plans", label: "Plans", needsRun: true },
  { route: "decisions", label: "Decisions", needsRun: true },
];

/** The bar on every screen: name, the screens, and the clock once a run is open. */
export function TopBar(props: {
  route: Route;
  hasRun: boolean;
  clock?: ReactNode;
  status?: ReactNode;
}) {
  return (
    <header className="border-b border-line bg-white">
      <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-8">
        <a
          href={hrefFor("overview")}
          className="flex items-center gap-2.5 text-ink no-underline"
        >
          <Logo />
          <span className="font-display text-lg font-bold">FrostRoute</span>
        </a>
        <nav aria-label="Screens" className="flex flex-wrap gap-0.5">
          {NAV.filter((n) => props.hasRun || !n.needsRun).map((n) => (
            <a
              key={n.route}
              href={hrefFor(n.route)}
              aria-current={props.route === n.route ? "page" : undefined}
              className={`rounded-full px-3 py-2 text-sm no-underline ${
                props.route === n.route
                  ? "bg-ink font-semibold text-white"
                  : "text-slate-600 hover:bg-slate-100"
              }`}
              data-testid={`nav-${n.route}`}
            >
              {n.label}
            </a>
          ))}
        </nav>
        <div className="flex flex-wrap items-center gap-3">
          {props.clock}
          {props.status}
        </div>
      </div>
    </header>
  );
}

const pct = (minute: number, horizon: number) =>
  `${Math.max(0, Math.min(100, (minute / horizon) * 100))}%`;

/**
 * The day as one bar: fog windows, the planned arrival, the deadline and the
 * new arrival of the order most at risk, and where the clock is now.
 */
export function DayTimeline(props: {
  minute: number;
  horizon: number;
  at: (minute: number) => string;
  headline?: OrderImpact;
  disruptions: Disruption[];
  fogName: (zoneId: string) => string;
}) {
  const { horizon, at, headline: i } = props;
  const late = i && i.revisedEta !== i.originalEta;
  return (
    <div
      className="border-b border-line bg-white px-4 py-2.5 sm:px-8"
      data-testid="day-timeline"
    >
      <div className="relative mx-auto h-8 max-w-[1376px]">
        <div className="absolute inset-x-0 top-3 h-1.5 rounded-full bg-line" />
        <div
          className="absolute top-3 left-0 h-1.5 rounded-full bg-blue-600"
          style={{ width: pct(props.minute, horizon) }}
        />
        {props.disruptions.map((d) => (
          <div
            key={d.id}
            title={`${props.fogName(d.zoneId)}: ${at(d.startMinute)} to ${at(d.endMinute)}`}
            className={`absolute top-2 h-3.5 rounded border ${
              d.effect.type === "closure"
                ? "border-rose-600 bg-rose-100/80"
                : "border-amber-500 bg-amber-100/80"
            }`}
            style={{
              left: pct(d.startMinute, horizon),
              width: `calc(${pct(d.endMinute, horizon)} - ${pct(d.startMinute, horizon)})`,
            }}
          />
        ))}
        {i && (
          <>
            <div
              title={`Planned arrival ${at(i.originalEta)}`}
              className="absolute top-1.5 size-4 -translate-x-1/2 rounded-full border-[3px] border-blue-600 bg-white"
              style={{ left: pct(i.originalEta, horizon) }}
            />
            <div
              title={`Deadline ${at(i.deadlineMinute)}`}
              className="absolute top-0.5 bottom-0.5 w-[3px] -translate-x-1/2 bg-ink"
              style={{ left: pct(i.deadlineMinute, horizon) }}
            />
            {late && (
              <div
                title={`Now arriving ${at(i.revisedEta)}`}
                className={`absolute top-1.5 size-4 -translate-x-1/2 rounded-full ${
                  i.minutesLate > 0 ? "bg-rose-600" : "bg-amber-500"
                }`}
                style={{ left: pct(i.revisedEta, horizon) }}
              />
            )}
          </>
        )}
      </div>
      <div className="mx-auto mt-0.5 flex max-w-[1376px] flex-wrap justify-between gap-x-4 text-[11px] text-slate-500">
        <span>{at(0)}</span>
        {props.disruptions.slice(0, 1).map((d) => (
          <span key={d.id} className="text-rose-700">
            Fog: {props.fogName(d.zoneId)}{" "}
            {at(d.startMinute).replace(/ .*$/, "")}–{at(d.endMinute)}
          </span>
        ))}
        {i && (
          <span>
            planned {at(i.originalEta).replace(/ .*$/, "")} ·{" "}
            <b className="text-ink">
              deadline {at(i.deadlineMinute).replace(/ .*$/, "")}
            </b>
            {late && (
              <span
                className={
                  i.minutesLate > 0 ? "text-rose-700" : "text-amber-700"
                }
              >
                {" "}
                · now {at(i.revisedEta).replace(/ .*$/, "")}
              </span>
            )}
          </span>
        )}
        <span>{at(horizon).replace(/ IST \(\+1d\)$/, " next day")}</span>
      </div>
    </div>
  );
}
