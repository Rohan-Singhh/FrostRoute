import { useState, type ReactNode } from "react";
import {
  HORIZON_MINUTE,
  type FogEffect,
  type NetworkSnapshot,
  type RunView,
} from "../../../../packages/contracts/src/index";
import { clockAt } from "../format";
import type { FogRequest } from "../panels/FogPanel";
import { ActionBar, bigButton } from "../ui";

/** Plain words for each fog belt. Belts without a line show their name only. */
const BELTS: Record<string, { title: string; text: string }> = {
  "FOG-AGE": {
    title: "Agra → Etawah",
    text: "Fog right after Agra, on the expressway to Lucknow.",
  },
  "FOG-YEW": {
    title: "Yamuna Expressway",
    text: "Fog between Jewar and Agra, on the way from Delhi.",
  },
  "FOG-ELK": {
    title: "Etawah → Kannauj",
    text: "Fog further along the expressway to Lucknow.",
  },
  "FOG-RHK": {
    title: "Moradabad → Bareilly",
    text: "Only the back-up road. The main road stays clear.",
  },
};
const ORDER = ["FOG-AGE", "FOG-YEW", "FOG-ELK", "FOG-RHK"];

type How = "closed" | "thick" | "light";
const HOW: Record<How, { label: string; words: string; effect: FogEffect }> = {
  closed: {
    label: "Road closed",
    words: "closed",
    effect: { type: "closure" },
  },
  thick: {
    label: "Thick fog",
    words: "in thick fog (40% speed)",
    effect: { type: "slowdown", speedPercent: 40 },
  },
  light: {
    label: "Light fog",
    words: "in light fog (60% speed)",
    effect: { type: "slowdown", speedPercent: 60 },
  },
};
const HOWS: How[] = ["closed", "thick", "light"];
const HOURS = [2, 4, 6];

interface FogPick {
  how: How;
  hours: number;
}

const FogIcon = () => (
  <svg
    width="26"
    height="26"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    aria-hidden="true"
  >
    <path d="M3 9h13M6 13h15M3 17h12M8 5h9" />
  </svg>
);
const SunIcon = () => (
  <svg
    width="26"
    height="26"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    aria-hidden="true"
  >
    <circle cx="12" cy="12" r="4" />
    <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
  </svg>
);

function Toggle(props: {
  picked: boolean;
  onToggle: () => void;
  icon: ReactNode;
  title: string;
  text: string;
  tone: "red" | "green";
  kind: "checkbox" | "radio";
  testId: string;
  children?: ReactNode;
}) {
  const on =
    props.tone === "red"
      ? "border-2 border-rose-600 bg-rose-50"
      : "border-2 border-emerald-600 bg-emerald-50";
  return (
    <div
      className={`rounded-2xl ${
        props.picked ? on : "border border-line bg-white hover:border-slate-300"
      }`}
      data-testid={props.testId}
      data-picked={props.picked}
    >
      <label className="flex min-h-24 cursor-pointer gap-3.5 p-5">
        <input
          type="checkbox"
          className="sr-only"
          checked={props.picked}
          onChange={props.onToggle}
        />
        <span
          className={`mt-0.5 flex-none ${props.tone === "red" ? "text-rose-600" : "text-emerald-600"}`}
        >
          {props.icon}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-base font-bold">{props.title}</span>
          <span className="mt-1 block text-sm text-slate-600">
            {props.text}
          </span>
        </span>
        <span
          className={`flex size-6 flex-none items-center justify-center text-sm text-white ${
            props.kind === "radio" ? "rounded-full" : "rounded-md"
          } ${
            props.picked
              ? props.tone === "red"
                ? "bg-rose-600"
                : "bg-emerald-600"
              : "border-2 border-slate-300"
          }`}
          aria-hidden="true"
        >
          {props.picked ? "✓" : ""}
        </span>
      </label>
      {props.picked && props.children && (
        <div className="flex flex-wrap gap-x-6 gap-y-3 border-t border-rose-200 px-5 pt-3 pb-5">
          {props.children}
        </div>
      )}
    </div>
  );
}

function Segments<T extends string | number>(props: {
  label: string;
  options: { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
  testId: string;
}) {
  return (
    <fieldset data-testid={props.testId}>
      <legend className="mb-1.5 text-sm text-slate-500">{props.label}</legend>
      <div className="inline-flex flex-wrap gap-1 rounded-xl bg-white/70 p-1 ring-1 ring-slate-200">
        {props.options.map((o) => (
          <button
            key={o.label}
            type="button"
            aria-pressed={o.value === props.value}
            onClick={() => props.onChange(o.value)}
            className={`min-h-10 cursor-pointer rounded-lg px-3 text-sm ${
              o.value === props.value
                ? "bg-rose-600 font-bold text-white"
                : "text-slate-700"
            }`}
          >
            {o.label}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

/**
 * Step 2: today's weather. Fog on one road or several, each with how bad and
 * how long, or a clear day. Fog here is a what-if the visitor picks, not a
 * forecast.
 */
export function Scenario(props: {
  run: RunView;
  live: NetworkSnapshot;
  minute: number;
  busy: boolean;
  /** Adds the fog (none for a clear day) and starts the clock. True when all of it was applied. */
  onStart: (fog: FogRequest[]) => Promise<boolean>;
  onBack: () => void;
}) {
  const { live, minute } = props;
  const at = (m: number) => clockAt(m, props.run.clockStartLabel);
  const zones = [...live.fogZones].sort(
    (a, b) =>
      ((ORDER.indexOf(a.id) + 99) % 99) - ((ORDER.indexOf(b.id) + 99) % 99),
  );
  const [picked, setPicked] = useState<Record<string, FogPick>>(() => {
    const first: Record<string, FogPick> = {};
    if (zones.some((z) => z.id === "FOG-AGE")) {
      first["FOG-AGE"] = { how: "closed", hours: 6 };
    }
    return first;
  });
  // One event ID per fog, kept for a retry so no fog is ever added twice.
  const [pending, setPending] = useState<FogRequest[] | null>(null);
  const ended = minute >= HORIZON_MINUTE;
  const start = Math.min(HORIZON_MINUTE - 1, Math.ceil(minute));
  const endOf = (hours: number) => Math.min(HORIZON_MINUTE, start + hours * 60);
  const chosen = zones.filter((z) => picked[z.id]);
  const clear = chosen.length === 0;
  const name = (id: string) =>
    BELTS[id]?.title ?? live.fogZones.find((z) => z.id === id)?.name ?? id;
  const hhmm = (m: number) => at(m).replace(/ .*$/, "");

  function toggle(id: string) {
    setPending(null);
    setPicked((p) => {
      const next = { ...p };
      if (next[id]) delete next[id];
      else next[id] = { how: "closed", hours: 6 };
      return next;
    });
  }
  function set(id: string, change: Partial<FogPick>) {
    setPending(null);
    setPicked((p) => ({ ...p, [id]: { ...p[id]!, ...change } }));
  }

  async function begin() {
    const requests: FogRequest[] =
      pending ??
      chosen.map((z) => ({
        eventId: crypto.randomUUID(),
        kind: "fog",
        zoneId: z.id,
        startMinute: start,
        endMinute: endOf(picked[z.id]!.hours),
        effect: HOW[picked[z.id]!.how].effect,
      }));
    setPending(requests);
    if (await props.onStart(requests)) setPending(null);
  }

  const one = chosen[0];
  return (
    <>
      <main className="mx-auto max-w-[1000px] px-4 pt-6 pb-10 sm:px-8">
        <button
          type="button"
          onClick={props.onBack}
          className="min-h-11 cursor-pointer text-slate-600"
        >
          ← Back
        </button>
        <h1 className="font-display mt-1 text-4xl font-bold tracking-tight">
          What&apos;s the weather today?
        </h1>
        <p className="mt-2 text-slate-600">
          It&apos;s {hhmm(minute)}.{" "}
          {minute === 0
            ? "Three trucks are about to leave."
            : "The trucks are on their way."}{" "}
          Pick one or more roads for fog, and how bad it is on each. Or pick a
          clear day.
        </p>

        <fieldset className="mt-6">
          <legend className="sr-only">Today&apos;s weather</legend>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(340px,100%),1fr))] items-start gap-3">
            {zones.map((z) => {
              const p = picked[z.id];
              return (
                <Toggle
                  key={z.id}
                  picked={Boolean(p)}
                  onToggle={() => toggle(z.id)}
                  icon={<FogIcon />}
                  title={name(z.id)}
                  text={BELTS[z.id]?.text ?? z.name}
                  tone="red"
                  kind="checkbox"
                  testId={`belt-${z.id}`}
                >
                  {p && (
                    <>
                      <Segments
                        label="How bad?"
                        options={HOWS.map((k) => ({
                          value: k,
                          label: HOW[k].label,
                        }))}
                        value={p.how}
                        onChange={(how) => set(z.id, { how })}
                        testId={`how-${z.id}`}
                      />
                      <Segments
                        label="For how long?"
                        options={HOURS.map((h) => ({
                          value: h,
                          label: `${h} h`,
                        }))}
                        value={p.hours}
                        onChange={(hours) => set(z.id, { hours })}
                        testId={`hours-${z.id}`}
                      />
                    </>
                  )}
                </Toggle>
              );
            })}
            <Toggle
              picked={clear}
              onToggle={() => {
                setPending(null);
                setPicked({});
              }}
              icon={<SunIcon />}
              title="No fog today"
              text="A clear day. Watch every delivery arrive on time."
              tone="green"
              kind="radio"
              testId="belt-clear"
            />
          </div>
        </fieldset>
        <p className="mt-3 text-sm text-slate-500">
          Road closed: no truck can pass. Thick fog: trucks drive at 40% of
          their speed. Light fog: 60%. All fog starts now.
        </p>
        {ended && (
          <p className="mt-4 text-sm text-amber-700">
            The simulated day is over. Start over from the first step.
          </p>
        )}
      </main>
      <ActionBar>
        <p className="text-base" data-testid="weather-summary">
          {clear ? (
            <b>A clear day, no fog</b>
          ) : chosen.length === 1 && one ? (
            <>
              <b>
                {name(one.id)} {HOW[picked[one.id]!.how].words}
              </b>{" "}
              <span className="text-slate-600">
                from {hhmm(start)} to {hhmm(endOf(picked[one.id]!.hours))}
              </span>
            </>
          ) : (
            <>
              <b>Fog on {chosen.length} roads:</b>{" "}
              <span className="text-slate-600">
                {chosen
                  .map(
                    (z) =>
                      `${name(z.id)} ${HOW[picked[z.id]!.how].label.toLowerCase()} to ${hhmm(endOf(picked[z.id]!.hours))}`,
                  )
                  .join(" · ")}
              </span>
            </>
          )}
        </p>
        <button
          type="button"
          className={bigButton(clear ? "ink" : "red")}
          disabled={props.busy || ended}
          onClick={() => void begin()}
          data-testid="start-day"
        >
          {props.busy
            ? "Starting…"
            : pending
              ? "Try again →"
              : "Start the day →"}
        </button>
      </ActionBar>
    </>
  );
}
