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

const HOW: Record<"closed" | "thick", { label: string; effect: FogEffect }> = {
  closed: { label: "Road closed", effect: { type: "closure" } },
  thick: { label: "Thick fog", effect: { type: "slowdown", speedPercent: 40 } },
};
const HOURS = [2, 4, 6];
const CLEAR = "clear";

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

function Choice(props: {
  picked: boolean;
  onPick: () => void;
  icon: ReactNode;
  title: string;
  text: string;
  tone: "red" | "green";
  testId: string;
}) {
  const on =
    props.tone === "red"
      ? "border-2 border-rose-600 bg-rose-50"
      : "border-2 border-emerald-600 bg-emerald-50";
  return (
    <label
      className={`flex min-h-24 cursor-pointer gap-3.5 rounded-2xl p-5 ${
        props.picked ? on : "border border-line bg-white hover:border-slate-300"
      }`}
      data-testid={props.testId}
    >
      <input
        type="radio"
        name="weather"
        className="sr-only"
        checked={props.picked}
        onChange={props.onPick}
      />
      <span
        className={`mt-0.5 flex-none ${props.tone === "red" ? "text-rose-600" : "text-emerald-600"}`}
      >
        {props.icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-base font-bold">{props.title}</span>
        <span className="mt-1 block text-sm text-slate-600">{props.text}</span>
      </span>
      <span
        className={`flex size-6 flex-none items-center justify-center rounded-full text-sm text-white ${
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
  );
}

function Segments<T extends string | number>(props: {
  label: string;
  options: { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <fieldset>
      <legend className="mb-2 text-sm text-slate-500">{props.label}</legend>
      <div className="inline-flex gap-1 rounded-xl bg-[#eeeee8] p-1">
        {props.options.map((o) => (
          <button
            key={o.label}
            type="button"
            aria-pressed={o.value === props.value}
            onClick={() => props.onChange(o.value)}
            className={`min-h-10 cursor-pointer rounded-lg px-4 text-sm ${
              o.value === props.value
                ? "bg-white font-bold shadow-sm"
                : "text-slate-600"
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
 * Step 2: today's weather. Fog on one road (how bad, how long) or a clear
 * day. Fog here is a what-if the visitor picks, not a forecast.
 */
export function Scenario(props: {
  run: RunView;
  live: NetworkSnapshot;
  minute: number;
  busy: boolean;
  /** Adds the fog (if any) and starts the clock. True when both were applied. */
  onStart: (fog: FogRequest | null) => Promise<boolean>;
  onBack: () => void;
}) {
  const { live, minute } = props;
  const at = (m: number) => clockAt(m, props.run.clockStartLabel);
  const zones = [...live.fogZones].sort(
    (a, b) =>
      ((ORDER.indexOf(a.id) + 99) % 99) - ((ORDER.indexOf(b.id) + 99) % 99),
  );
  const [choice, setChoice] = useState<string>(
    zones.some((z) => z.id === "FOG-AGE") ? "FOG-AGE" : CLEAR,
  );
  const [how, setHow] = useState<"closed" | "thick">("closed");
  const [hours, setHours] = useState(6);
  // One event ID per submission, kept for a retry so the fog is never added twice.
  const [pending, setPending] = useState<FogRequest | null>(null);
  const edit =
    <T,>(set: (v: T) => void) =>
    (v: T) => {
      setPending(null);
      set(v);
    };
  const ended = minute >= HORIZON_MINUTE;
  const start = Math.min(HORIZON_MINUTE - 1, Math.ceil(minute));
  const end = Math.min(HORIZON_MINUTE, start + hours * 60);
  const clear = choice === CLEAR;
  const name = (id: string) =>
    BELTS[id]?.title ?? live.fogZones.find((z) => z.id === id)?.name ?? id;
  const hhmm = (m: number) => at(m).replace(/ .*$/, "");

  async function begin() {
    const request: FogRequest | null = clear
      ? null
      : (pending ?? {
          eventId: crypto.randomUUID(),
          kind: "fog",
          zoneId: choice,
          startMinute: start,
          endMinute: end,
          effect: HOW[how].effect,
        });
    setPending(request);
    if (await props.onStart(request)) setPending(null);
  }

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
          Choose a road for the fog, or a clear day.
        </p>

        <fieldset className="mt-6">
          <legend className="sr-only">Today&apos;s weather</legend>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(280px,1fr))] gap-3">
            {zones.map((z) => (
              <Choice
                key={z.id}
                picked={choice === z.id}
                onPick={() => edit(setChoice)(z.id)}
                icon={<FogIcon />}
                title={name(z.id)}
                text={BELTS[z.id]?.text ?? z.name}
                tone="red"
                testId={`belt-${z.id}`}
              />
            ))}
            <Choice
              picked={clear}
              onPick={() => edit(setChoice)(CLEAR)}
              icon={<SunIcon />}
              title="No fog today"
              text="A clear day. Watch every delivery arrive on time."
              tone="green"
              testId="belt-clear"
            />
          </div>
        </fieldset>

        {!clear && (
          <div className="mt-4 flex flex-wrap gap-x-8 gap-y-4 rounded-2xl border border-line bg-white p-5">
            <Segments
              label="How bad?"
              options={(["closed", "thick"] as const).map((k) => ({
                value: k,
                label: HOW[k].label,
              }))}
              value={how}
              onChange={edit(setHow)}
            />
            <Segments
              label="For how long?"
              options={HOURS.map((h) => ({ value: h, label: `${h} h` }))}
              value={hours}
              onChange={edit(setHours)}
            />
          </div>
        )}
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
          ) : (
            <>
              <b>
                {name(choice)} {how === "closed" ? "closed" : "in thick fog"}
              </b>{" "}
              <span className="text-slate-600">
                from {hhmm(start)} to {hhmm(end)}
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
