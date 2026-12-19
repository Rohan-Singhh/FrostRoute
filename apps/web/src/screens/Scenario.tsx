import { useState, type ReactNode } from "react";
import {
  HORIZON_MINUTE,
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
  forecastDateLabel,
  forecastDay,
  forecastTitle,
  readAtLabel,
  thresholdsLine,
  type Forecast,
} from "../forecast";
import {
  DEFAULT_FIXTURE,
  HANDOVER_FIXTURE,
  dayPresets,
  defaultSetup,
  eventStart,
  fixtureSnapshot,
  fogWindow,
  handoverPreset,
  matchPreset,
  type DayHow,
  type DaySetup,
  type FogPick,
  type PresetId,
} from "../presets";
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

type How = DayHow;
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

const PRESET_LOOK: Record<
  PresetId,
  { icon: string; on: string; text: string; tick: string }
> = {
  fog: {
    icon: FOG,
    on: "border-rose-600 bg-rose-50",
    text: "text-rose-600",
    tick: "bg-rose-600",
  },
  moving: {
    icon: FOG,
    on: "border-sky-700 bg-sky-50",
    text: "text-sky-700",
    tick: "bg-sky-700",
  },
  breakdown: {
    icon: TRUCK,
    on: "border-amber-600 bg-amber-50",
    text: "text-amber-600",
    tick: "bg-amber-600",
  },
  handover: {
    icon: TRUCK,
    on: "border-violet-700 bg-violet-50",
    text: "text-violet-700",
    tick: "bg-violet-700",
  },
  clear: {
    icon: SUN,
    on: "border-emerald-600 bg-emerald-50",
    text: "text-emerald-600",
    tick: "bg-emerald-600",
  },
};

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
  /**
   * Adds the events (none for a clear day) and starts the clock, on a new
   * run of `fixture` when the day runs on another network than this run's.
   * True when all were applied.
   */
  onStart: (events: DayEvent[], fixture: string) => Promise<boolean>;
  onBack: () => void;
}) {
  const at = (m: number) => clockAt(m, props.run.clockStartLabel);
  const hhmm = (m: number) => at(m).replace(/ .*$/, "");
  const current = props.run.fixtureId;
  // After an approval the day can only go on: it stays on this run. Before,
  // the ready-made days start from 05:00 on the network each one names.
  const locked = props.run.receipts.length > 0;
  // Before an approval, Start the day restarts the day (App's startDay resets
  // the run), so its events are built from 05:00, not from the clock now.
  const fresh = (id: string) =>
    locked && id === current
      ? { snapshot: props.live, minute: props.minute }
      : { snapshot: fixtureSnapshot(id) ?? props.live, minute: 0 };
  const base = fresh(locked ? current : DEFAULT_FIXTURE);
  const variant = locked ? null : fixtureSnapshot(HANDOVER_FIXTURE);
  const presets = dayPresets(base.snapshot, base.minute, hhmm, variant);
  // The day opens on the fog preset: one click on Start the day plays it.
  // Back on a handover run, it opens on that day.
  const [setup, setSetup] = useState<DaySetup>(() => {
    const back =
      !locked && current === HANDOVER_FIXTURE && variant
        ? handoverPreset(variant, hhmm)
        : null;
    return back ? { ...back.setup } : defaultSetup(base.snapshot);
  });
  const { picked, rule, breakdown } = setup;
  // The run the day goes on, and its network as the day would start.
  const target = locked ? current : (setup.fixture ?? DEFAULT_FIXTURE);
  const { snapshot: live, minute } = fresh(target);
  const zones = [...live.fogZones].sort(
    (a, b) =>
      ((ORDER.indexOf(a.id) + 99) % 99) - ((ORDER.indexOf(b.id) + 99) % 99),
  );
  // A day changed by hand is a custom day on the default network: only the
  // handover card itself runs on the handover network.
  const custom = (d: DaySetup): DaySetup => ({
    picked: d.picked,
    rule: d.rule,
    breakdown: d.breakdown,
  });
  const setPicked = (
    f: (p: Record<string, FogPick>) => Record<string, FogPick>,
  ) => setSetup((d) => ({ ...custom(d), picked: f(d.picked) }));
  const setRule = (f: (r: boolean) => boolean) =>
    setSetup((d) => ({ ...custom(d), rule: f(d.rule) }));
  const setBreakdown = (
    f:
      | DaySetup["breakdown"]
      | ((b: DaySetup["breakdown"]) => DaySetup["breakdown"]),
  ) =>
    setSetup((d) => ({
      ...custom(d),
      breakdown: typeof f === "function" ? f(d.breakdown) : f,
    }));
  const trucks = trucksOnTrips(live, minute);
  const preset: PresetId | null = matchPreset(presets, setup);
  const [forecast, setForecast] = useState<
    | { state: "idle" }
    | { state: "loading" }
    | { state: "error"; message: string }
    | { state: "ready"; data: Forecast }
  >({ state: "idle" });
  // One event ID per event, kept for a retry so nothing is ever added twice.
  const [pending, setPending] = useState<DayEvent[] | null>(null);
  const ended = minute >= HORIZON_MINUTE;
  const start = eventStart(minute);
  const windowOf = (id: string) => fogWindow(picked[id]!, minute);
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
    setPicked(() => next);
  }
  function choose(id: PresetId) {
    const p = presets.find((x) => x.id === id);
    if (!p) return;
    edit();
    setSetup({
      picked: { ...p.setup.picked },
      rule: p.setup.rule,
      breakdown: p.setup.breakdown && { ...p.setup.breakdown },
      ...(p.setup.fixture ? { fixture: p.setup.fixture } : {}),
    });
  }

  async function begin() {
    const requests: DayEvent[] = pending ?? [
      ...chosen.map((z): DayEvent => ({
        eventId: crypto.randomUUID(),
        kind: HOW[picked[z.id]!.how].kind,
        zoneId: z.id,
        ...windowOf(z.id),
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
    if (await props.onStart(requests, target)) setPending(null);
  }

  const summary: string[] = [
    ...chosen.map((z) => {
      const w = windowOf(z.id);
      const from = w.startMinute > start ? ` from ${hhmm(w.startMinute)}` : "";
      return `${name(z.id)} ${HOW[picked[z.id]!.how].words}${from} until ${hhmm(w.endMinute)}`;
    }),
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
          It&apos;s {hhmm(minute)}
          {minute === 0
            ? " and the trucks are setting off."
            : " and the trucks are on their way."}{" "}
          Pick a day, then start it.
        </p>

        <div
          className="mt-6 grid grid-cols-[repeat(auto-fit,minmax(min(280px,100%),1fr))] gap-3"
          role="group"
          aria-label="Ready-made days"
        >
          {presets.map((p) => {
            const on = preset === p.id;
            const look = PRESET_LOOK[p.id];
            return (
              <button
                key={p.id}
                type="button"
                aria-pressed={on}
                onClick={() => choose(p.id)}
                data-testid={`preset-${p.id}`}
                data-picked={on}
                className={`flex min-h-36 cursor-pointer flex-col gap-2 rounded-2xl p-5 text-left ${
                  on
                    ? `border-2 ${look.on}`
                    : "border border-line bg-white hover:border-slate-400"
                }`}
              >
                <span className="flex items-start gap-3">
                  <Icon d={look.icon} className={`flex-none ${look.text}`} />
                  <span className="min-w-0 flex-1 text-lg leading-snug font-bold">
                    {p.title}
                  </span>
                  <span
                    className={`flex size-7 flex-none items-center justify-center rounded-full text-white ${
                      on ? look.tick : "border-2 border-slate-300"
                    }`}
                    aria-hidden="true"
                  >
                    {on ? "✓" : ""}
                  </span>
                </span>
                <span className="text-[15px] text-slate-700">{p.text}</span>
              </button>
            );
          })}
        </div>

        <details
          className="group mt-6 rounded-2xl border border-line bg-white"
          data-testid="customise-day"
        >
          <summary
            className="flex min-h-14 cursor-pointer list-none items-center gap-3 px-5 py-3 [&::-webkit-details-marker]:hidden"
            data-testid="customise"
          >
            <span
              className="text-slate-500 transition-transform group-open:rotate-90"
              aria-hidden="true"
            >
              ▸
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-lg font-bold">Customise the day</span>
              <span className="block text-[15px] text-slate-600">
                Choose the roads, how bad and how long, the real forecast, the
                speed limit or a breakdown, or combine them.
              </span>
            </span>
            {preset === null && (
              <span
                className="flex-none rounded-full bg-amber-100 px-3 py-1 text-sm font-semibold text-amber-800"
                data-testid="custom-day"
              >
                Custom
              </span>
            )}
          </summary>
          <div className="border-t border-slate-200 px-3 pb-6 sm:px-5">
            <section
              className="mt-6 rounded-2xl border border-sky-200 bg-sky-50 p-5"
              data-testid="forecast"
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0 flex-[1_1_420px]">
                  <p className="text-lg font-bold" data-testid="forecast-title">
                    {forecast.state === "ready"
                      ? forecastTitle(
                          new Date(forecast.data.fetchedAt),
                          forecast.data.day,
                        )
                      : forecastTitle(new Date())}
                  </p>
                  <p className="text-[15px] text-slate-700">
                    Real visibility for each belt of road on{" "}
                    {forecastDateLabel(
                      forecast.state === "ready"
                        ? forecast.data.day
                        : forecastDay(new Date()),
                    )}{" "}
                    from 05:00, from the{" "}
                    <a
                      href={FORECAST_URL}
                      target="_blank"
                      rel="noreferrer"
                      className="text-sky-800 underline"
                    >
                      {FORECAST_SOURCE}
                    </a>
                    .
                  </p>
                  <p className="mt-1 text-sm text-slate-600">
                    {thresholdsLine()}.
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
                  Couldn&apos;t load the forecast: {forecast.message}. Pick the
                  fog yourself below.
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
                    <span
                      className="text-sm text-slate-600"
                      data-testid="forecast-read"
                    >
                      Forecast for {forecastDateLabel(forecast.data.day)}, read
                      at {readAtLabel(forecast.data.fetchedAt)}.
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
                  setSetup({ picked: {}, rule: false, breakdown: null });
                }}
                icon={SUN}
                title="No fog today"
                text="A clear day with no trouble. Watch every delivery arrive on time."
                tone="green"
                testId="belt-clear"
              />
            </Section>
          </div>
        </details>

        {ended && (
          <p className="mt-4 text-amber-700">
            The simulated day is over. Start over from the first step.
          </p>
        )}
      </main>
      <ActionBar>
        <div className="min-w-0 flex-1 text-base" data-testid="weather-summary">
          {preset === null && (
            <span className="mr-2 rounded-full bg-amber-100 px-2.5 py-0.5 text-sm font-semibold text-amber-800">
              Custom day
            </span>
          )}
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
