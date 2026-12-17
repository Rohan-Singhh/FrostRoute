import { useState, type ReactNode } from "react";
import {
  HORIZON_MINUTE,
  type BreakdownCause,
  type FogEffect,
  type NetworkSnapshot,
  type RunView,
} from "../../../../packages/contracts/src/index";
import { duration } from "../costs";
import {
  BREAKDOWNS,
  CAUSES,
  WINTER_RULES,
  breakdownPlaces,
  trucksOnTrips,
  type DayEvent,
} from "../events";
import { clockAt } from "../format";
import {
  FORECAST_SOURCE,
  FORECAST_URL,
  fetchForecast,
  type Forecast,
} from "../forecast";
import { ActionBar, bigButton } from "../ui";

/** Plain words for each fog belt. Belts without a line show their name only. */
const BELTS: Record<string, { title: string; text: string }> = {
  "FOG-AGE": {
    title: "Agra → Etawah",
    text: "Right after Agra, on the expressway to Lucknow.",
  },
  "FOG-YEW": {
    title: "Yamuna Expressway",
    text: "Between Jewar and Agra, on the way from Delhi.",
  },
  "FOG-ELK": {
    title: "Etawah → Kannauj",
    text: "Further along the expressway to Lucknow.",
  },
  "FOG-RHK": {
    title: "Moradabad → Bareilly",
    text: "Only the back-up road. The main road stays clear.",
  },
};
const ORDER = ["FOG-AGE", "FOG-YEW", "FOG-ELK", "FOG-RHK"];

type How = "closed" | "thick" | "light" | "pileup";
const HOW: Record<
  How,
  { label: string; words: string; effect: FogEffect; kind: "fog" | "accident" }
> = {
  closed: {
    label: "Fog: road closed",
    words: "closed by fog",
    effect: { type: "closure" },
    kind: "fog",
  },
  thick: {
    label: "Thick fog",
    words: "in thick fog (trucks at 40% speed)",
    effect: { type: "slowdown", speedPercent: 40 },
    kind: "fog",
  },
  light: {
    label: "Light fog",
    words: "in light fog (trucks at 60% speed)",
    effect: { type: "slowdown", speedPercent: 60 },
    kind: "fog",
  },
  pileup: {
    label: "Pile-up: road closed",
    words: "closed by a pile-up",
    effect: { type: "closure" },
    kind: "accident",
  },
};
const HOWS: How[] = ["closed", "thick", "light", "pileup"];
const HOURS = [2, 4, 6];
const RULE = WINTER_RULES.rules.find((r) => r.id === "upeida-agra-lucknow");
const YAMUNA = WINTER_RULES.rules.find((r) => r.id === "yeida-yamuna");

interface FogPick {
  how: How;
  hours: number;
}
interface Breakdown {
  vehicleId: string;
  cause: BreakdownCause;
  nodeId: string;
}

const Icon = ({ d, className }: { d: string; className?: string }) => (
  <svg
    width="28"
    height="28"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    className={className}
  >
    <path d={d} />
  </svg>
);
const FOG = "M3 9h13M6 13h15M3 17h12M8 5h9";
const SUN =
  "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4";
const GAUGE = "M12 14l4-6M3.5 18a9 9 0 1 1 17 0";
const TRUCK =
  "M1 6h12v10H1zM13 9h5l4 4v3h-9zM5 19a2 2 0 1 0 0-.1M18 19a2 2 0 1 0 0-.1";

function Section(props: {
  title: string;
  hint?: string;
  children: ReactNode;
  testId?: string;
}) {
  return (
    <section className="mt-8" data-testid={props.testId}>
      <h2 className="text-xl font-bold">{props.title}</h2>
      {props.hint && (
        <p className="mt-1 text-[15px] text-slate-600">{props.hint}</p>
      )}
      <div className="mt-3">{props.children}</div>
    </section>
  );
}

function Toggle(props: {
  picked: boolean;
  onToggle: () => void;
  icon: string;
  title: string;
  text: string;
  tone: "red" | "green" | "amber";
  testId: string;
  children?: ReactNode;
}) {
  const tone = {
    red: ["border-rose-600 bg-rose-50", "text-rose-600", "bg-rose-600"],
    green: [
      "border-emerald-600 bg-emerald-50",
      "text-emerald-600",
      "bg-emerald-600",
    ],
    amber: ["border-amber-600 bg-amber-50", "text-amber-600", "bg-amber-600"],
  }[props.tone];
  return (
    <div
      className={`rounded-2xl ${
        props.picked
          ? `border-2 ${tone[0]}`
          : "border border-line bg-white hover:border-slate-400"
      }`}
      data-testid={props.testId}
      data-picked={props.picked}
    >
      <label className="flex min-h-24 cursor-pointer gap-4 p-5">
        <input
          type="checkbox"
          className="sr-only"
          checked={props.picked}
          onChange={props.onToggle}
        />
        <Icon d={props.icon} className={`mt-0.5 flex-none ${tone[1]}`} />
        <span className="min-w-0 flex-1">
          <span className="block text-lg font-bold">{props.title}</span>
          <span className="mt-1 block text-[15px] text-slate-600">
            {props.text}
          </span>
        </span>
        <span
          className={`flex size-7 flex-none items-center justify-center rounded-lg text-white ${
            props.picked ? tone[2] : "border-2 border-slate-300"
          }`}
          aria-hidden="true"
        >
          {props.picked ? "✓" : ""}
        </span>
      </label>
      {props.picked && props.children && (
        <div className="flex flex-wrap gap-x-6 gap-y-4 border-t border-slate-200 px-5 pt-4 pb-5">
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
    <fieldset data-testid={props.testId} className="min-w-0">
      <legend className="mb-2 text-[15px] font-semibold text-slate-700">
        {props.label}
      </legend>
      <div className="flex flex-wrap gap-2">
        {props.options.map((o) => (
          <button
            key={String(o.value)}
            type="button"
            aria-pressed={o.value === props.value}
            onClick={() => props.onChange(o.value)}
            className={`min-h-11 cursor-pointer rounded-xl border px-4 text-[15px] ${
              o.value === props.value
                ? "border-ink bg-ink font-bold text-white"
                : "border-slate-300 bg-white text-slate-800 hover:border-slate-500"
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
 * Step 2: what happens on the road today. Fog or pile-ups on one road or
 * several, the fog-season speed limit, a truck breakdown, or a clear day;
 * or today's real fog forecast. Every event here is a what-if the visitor
 * picks; the forecast is the one real input, labelled with its source.
 */
export function Scenario(props: {
  run: RunView;
  live: NetworkSnapshot;
  minute: number;
  busy: boolean;
  /** Adds the events (none for a clear day) and starts the clock. True when all were applied. */
  onStart: (events: DayEvent[]) => Promise<boolean>;
  onBack: () => void;
}) {
  const { live, minute } = props;
  const at = (m: number) => clockAt(m, props.run.clockStartLabel);
  const hhmm = (m: number) => at(m).replace(/ .*$/, "");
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
  const [rule, setRule] = useState(false);
  const trucks = trucksOnTrips(live, minute);
  const [breakdown, setBreakdown] = useState<Breakdown | null>(null);
  const [forecast, setForecast] = useState<
    | { state: "idle" }
    | { state: "loading" }
    | { state: "error"; message: string }
    | { state: "ready"; data: Forecast }
  >({ state: "idle" });
  // One event ID per event, kept for a retry so nothing is ever added twice.
  const [pending, setPending] = useState<DayEvent[] | null>(null);
  const ended = minute >= HORIZON_MINUTE;
  const start = Math.min(HORIZON_MINUTE - 1, Math.ceil(minute));
  const endOf = (hours: number) => Math.min(HORIZON_MINUTE, start + hours * 60);
  const chosen = zones.filter((z) => picked[z.id]);
  const clear = chosen.length === 0 && !rule && !breakdown;
  const name = (id: string) =>
    BELTS[id]?.title ?? live.fogZones.find((z) => z.id === id)?.name ?? id;
  const truckName = (id: string) =>
    live.vehicles.find((v) => v.id === id)?.name ?? id;

  const edit = () => setPending(null);
  function toggle(id: string) {
    edit();
    setPicked((p) => {
      const next = { ...p };
      if (next[id]) delete next[id];
      else next[id] = { how: "closed", hours: 6 };
      return next;
    });
  }
  function set(id: string, change: Partial<FogPick>) {
    edit();
    setPicked((p) => {
      const next = { ...p[id]!, ...change };
      // A pile-up is cleared sooner than fog lifts: two hours by default.
      if (change.how === "pileup" && p[id]?.how !== "pileup") {
        next.hours = WINTER_RULES.accident.defaultHours;
      }
      return { ...p, [id]: next };
    });
  }
  const places = breakdown
    ? breakdownPlaces(live, breakdown.vehicleId, minute)
    : [];
  function pickTruck(vehicleId: string) {
    edit();
    const first = breakdownPlaces(live, vehicleId, minute)[0];
    setBreakdown((b) =>
      first
        ? {
            vehicleId,
            cause: b?.cause ?? "tyre-burst",
            nodeId: first.nodeId,
          }
        : null,
    );
  }

  async function loadForecast() {
    setForecast({ state: "loading" });
    try {
      const data = await fetchForecast(zones);
      setForecast({ state: "ready", data });
    } catch (err) {
      setForecast({
        state: "error",
        message: err instanceof Error ? err.message : "it could not be read",
      });
    }
  }
  function applyForecast(data: Forecast) {
    edit();
    const next: Record<string, FogPick> = {};
    for (const b of data.belts) if (b.pick) next[b.zoneId] = b.pick;
    setPicked(next);
  }

  async function begin() {
    const requests: DayEvent[] = pending ?? [
      ...chosen.map((z): DayEvent => ({
        eventId: crypto.randomUUID(),
        kind: HOW[picked[z.id]!.how].kind,
        zoneId: z.id,
        startMinute: start,
        endMinute: endOf(picked[z.id]!.hours),
        effect: HOW[picked[z.id]!.how].effect,
      })),
      ...(rule && RULE
        ? [
            {
              eventId: crypto.randomUUID(),
              kind: "speed-limit" as const,
              ruleId: RULE.id,
            },
          ]
        : []),
      ...(breakdown
        ? [
            {
              eventId: crypto.randomUUID(),
              kind: "breakdown" as const,
              ...breakdown,
            },
          ]
        : []),
    ];
    setPending(requests);
    if (await props.onStart(requests)) setPending(null);
  }

  const summary: string[] = [
    ...chosen.map(
      (z) =>
        `${name(z.id)} ${HOW[picked[z.id]!.how].words} until ${hhmm(endOf(picked[z.id]!.hours))}`,
    ),
    ...(rule && RULE
      ? [
          `Trucks limited to ${RULE.limitKmh} km/h on the Agra–Lucknow Expressway`,
        ]
      : []),
    ...(breakdown
      ? [
          `${truckName(breakdown.vehicleId)}: ${BREAKDOWNS.causes[breakdown.cause].label.toLowerCase()} at ${places.find((p) => p.nodeId === breakdown.nodeId)?.name ?? breakdown.nodeId}`,
        ]
      : []),
  ];

  return (
    <>
      <main className="mx-auto max-w-[1040px] px-4 pt-6 pb-12 sm:px-8">
        <button
          type="button"
          onClick={props.onBack}
          className="min-h-11 cursor-pointer text-base text-slate-700"
        >
          ← Back
        </button>
        <h1 className="font-display mt-1 text-4xl font-bold tracking-tight">
          What happens on the road today?
        </h1>
        <p className="mt-2 text-lg text-slate-700">
          It&apos;s {hhmm(minute)}.{" "}
          {minute === 0
            ? `${trucks.length} trucks have deliveries today, and ${live.vehicles.length - trucks.length} wait at their warehouses as spares.`
            : "The trucks are on their way."}{" "}
          Add what goes wrong (as many things as you like), or pick a clear day.
        </p>

        <section
          className="mt-6 rounded-2xl border border-sky-200 bg-sky-50 p-5"
          data-testid="forecast"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 flex-[1_1_420px]">
              <p className="text-lg font-bold">
                Today&apos;s real fog forecast
              </p>
              <p className="text-[15px] text-slate-700">
                Visibility for each belt of road this morning, from the{" "}
                <a
                  href={FORECAST_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="text-sky-800 underline"
                >
                  {FORECAST_SOURCE}
                </a>
                . Under 200 m closes the road, under 500 m is thick fog and
                under 1 km is light fog.
              </p>
            </div>
            <button
              type="button"
              className="min-h-11 cursor-pointer rounded-xl border border-sky-700 bg-white px-4 font-semibold text-sky-900 disabled:opacity-50"
              disabled={forecast.state === "loading"}
              onClick={() => void loadForecast()}
              data-testid="load-forecast"
            >
              {forecast.state === "loading"
                ? "Loading…"
                : forecast.state === "ready"
                  ? "Load again"
                  : "Load the forecast"}
            </button>
          </div>
          {forecast.state === "error" && (
            <p className="mt-3 text-[15px] text-amber-800" role="alert">
              Couldn&apos;t load the forecast: {forecast.message}. Pick the fog
              yourself below.
            </p>
          )}
          {forecast.state === "ready" && (
            <div className="mt-3" data-testid="forecast-result">
              <ul className="grid gap-1.5 text-[15px]">
                {forecast.data.belts.map((b) => {
                  const worst = Math.min(...b.visibility.slice(0, 6));
                  return (
                    <li key={b.zoneId} className="flex flex-wrap gap-x-2">
                      <b>{name(b.zoneId)}:</b>
                      <span>
                        {Number.isFinite(worst)
                          ? `lowest ${worst >= 1000 ? `${(worst / 1000).toFixed(1)} km` : `${Math.round(worst)} m`} between 05:00 and 11:00`
                          : "no reading"}
                      </span>
                      <span className="font-semibold">
                        →{" "}
                        {b.pick
                          ? `${HOW[b.pick.how].label.toLowerCase()} for ${b.pick.hours} hours`
                          : "clear"}
                      </span>
                    </li>
                  );
                })}
              </ul>
              <div className="mt-3 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  className="min-h-11 cursor-pointer rounded-xl bg-sky-800 px-4 font-semibold text-white"
                  onClick={() => applyForecast(forecast.data)}
                  data-testid="use-forecast"
                >
                  Use this forecast
                </button>
                <span className="text-sm text-slate-600">
                  Forecast for {forecast.data.day}, read at{" "}
                  {new Date(forecast.data.fetchedAt).toLocaleTimeString()}.
                </span>
              </div>
            </div>
          )}
        </section>

        <Section
          title="Fog and pile-ups"
          hint="Pick one or more roads. Each can have its own kind of trouble and length."
        >
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(360px,100%),1fr))] items-start gap-3">
            {zones.map((z) => {
              const p = picked[z.id];
              return (
                <Toggle
                  key={z.id}
                  picked={Boolean(p)}
                  onToggle={() => toggle(z.id)}
                  icon={FOG}
                  title={name(z.id)}
                  text={BELTS[z.id]?.text ?? z.name}
                  tone="red"
                  testId={`belt-${z.id}`}
                >
                  {p && (
                    <>
                      <Segments
                        label="What happens?"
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
                          label: `${h} hours`,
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
          </div>
        </Section>

        {RULE && (
          <Section
            title="Rules in force"
            hint="Limits the expressway authorities set for the fog season."
          >
            <Toggle
              picked={rule}
              onToggle={() => {
                edit();
                setRule((r) => !r);
              }}
              icon={GAUGE}
              title="Fog-season speed limit for trucks"
              text={`Trucks are limited to ${RULE.limitKmh} km/h on the Agra–Lucknow Expressway (${RULE.authority}, until 15 Feb), down from the 55 km/h the network assumes.${YAMUNA ? ` The Yamuna Expressway's ${YAMUNA.limitKmh} km/h truck limit is above that, so it changes nothing here.` : ""}`}
              tone="amber"
              testId="rule-speed-limit"
            />
          </Section>
        )}

        {trucks.length > 0 && (
          <Section
            title="Truck trouble"
            hint="A truck on its way can break down. It stops where it is until a mechanic fixes it."
            testId="truck-trouble"
          >
            <Toggle
              picked={Boolean(breakdown)}
              onToggle={() => {
                if (breakdown) {
                  edit();
                  setBreakdown(null);
                } else pickTruck(trucks[0]!.id);
              }}
              icon={TRUCK}
              title="A truck breaks down"
              text="A burst tyre, a dead battery on a cold morning, or an engine failure."
              tone="amber"
              testId="breakdown"
            >
              {breakdown && (
                <>
                  <Segments
                    label="Which truck?"
                    options={trucks.map((t) => ({
                      value: t.id,
                      label: t.name,
                    }))}
                    value={breakdown.vehicleId}
                    onChange={pickTruck}
                    testId="breakdown-truck"
                  />
                  <Segments
                    label="What happens?"
                    options={CAUSES.map((c) => ({
                      value: c,
                      label: `${BREAKDOWNS.causes[c].label} (about ${duration(BREAKDOWNS.causes[c].repairMinutes)})`,
                    }))}
                    value={breakdown.cause}
                    onChange={(cause) => {
                      edit();
                      setBreakdown({ ...breakdown, cause });
                    }}
                    testId="breakdown-cause"
                  />
                  <Segments
                    label="Where? (places still ahead on its route)"
                    options={places.map((p) => ({
                      value: p.nodeId,
                      label: `${p.name} · ${hhmm(p.minute)}`,
                    }))}
                    value={breakdown.nodeId}
                    onChange={(nodeId) => {
                      edit();
                      setBreakdown({ ...breakdown, nodeId });
                    }}
                    testId="breakdown-place"
                  />
                </>
              )}
            </Toggle>
          </Section>
        )}

        <Section title="Or nothing goes wrong">
          <Toggle
            picked={clear}
            onToggle={() => {
              edit();
              setPicked({});
              setRule(false);
              setBreakdown(null);
            }}
            icon={SUN}
            title="No fog today"
            text="A clear day with no trouble. Watch every delivery arrive on time."
            tone="green"
            testId="belt-clear"
          />
        </Section>

        {ended && (
          <p className="mt-4 text-amber-700">
            The simulated day is over. Start over from the first step.
          </p>
        )}
      </main>
      <ActionBar>
        <div className="min-w-0 flex-1 text-base" data-testid="weather-summary">
          {clear ? (
            <b>A clear day, nothing goes wrong</b>
          ) : summary.length === 1 ? (
            <b>{summary[0]}</b>
          ) : (
            <>
              <b>{summary.length} things go wrong:</b>{" "}
              <span className="text-slate-700">{summary.join(" · ")}</span>
            </>
          )}
        </div>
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
