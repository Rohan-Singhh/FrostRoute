import { useState } from "react";
import {
  HORIZON_MINUTE,
  type NetworkSnapshot,
  type RunView,
} from "../../../../packages/contracts/src/index";
import { PRESET_FOG } from "../fog";
import { clockAt } from "../format";
import { EFFECTS, EFFECT_LABELS, type FogRequest } from "../panels/FogPanel";
import { Badge, Button, Label, type Tone } from "../ui";

/** What each fog belt does to the demo, in a line. Unknown belts get their name only. */
const BELT_NOTES: Record<string, { text: string; tag: string; tone: Tone }> = {
  "FOG-YEW": {
    text: "On Truck 1's way from Delhi to Agra. Dense fog here makes the hospital delivery late.",
    tag: "main route",
    tone: "warn",
  },
  "FOG-AGE": {
    text: "Right after Agra. A closure here stops Truck 1 at Agra warehouse.",
    tag: "main route",
    tone: "warn",
  },
  "FOG-ELK": {
    text: "Further along the Agra–Lucknow Expressway, past the Etawah hub.",
    tag: "main route",
    tone: "warn",
  },
  "FOG-RHK": {
    text: "On the alternate route through Moradabad and Bareilly. The main route stays clear.",
    tag: "alternate route",
    tone: "muted",
  },
};

/**
 * The second screen: choose where the fog hits, how thick and for how long,
 * then start the day. Fog is a what-if the visitor picks, not a forecast.
 */
export function Scenario(props: {
  run: RunView;
  live: NetworkSnapshot;
  minute: number;
  busy: boolean;
  /** Adds the fog (if any) and starts the clock. True when both were applied. */
  onStart: (fog: FogRequest | null) => Promise<boolean>;
}) {
  const { live, minute } = props;
  const at = (m: number) => clockAt(m, props.run.clockStartLabel);
  const zones = live.fogZones;
  const [zoneId, setZoneId] = useState(
    zones.some((z) => z.id === "FOG-AGE")
      ? "FOG-AGE"
      : (zones[0]?.id ?? PRESET_FOG.zoneId),
  );
  const [effect, setEffect] = useState("closure");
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

  async function begin(withFog: boolean) {
    const request: FogRequest | null = withFog
      ? (pending ?? {
          eventId: crypto.randomUUID(),
          kind: "fog",
          zoneId,
          startMinute: start,
          endMinute: end,
          effect: EFFECTS[effect]!,
        })
      : null;
    setPending(request);
    if (await props.onStart(request)) setPending(null);
  }

  return (
    <main className="mx-auto max-w-[1100px] px-4 py-10 sm:px-8">
      <Label>
        Your run · {at(minute)} ·{" "}
        {minute === 0 ? "nothing has left yet" : "the day is under way"}
      </Label>
      <h1 className="font-display mt-2.5 text-4xl font-bold tracking-tight">
        Where does the fog hit?
      </h1>
      <p className="mt-2.5 text-slate-600">
        Fog here is a what-if you choose, not a forecast. You can add more later
        from the live view.
      </p>

      <fieldset className="mt-7">
        <legend className="sr-only">Fog-prone stretch</legend>
        <div className="grid grid-cols-[repeat(auto-fit,minmax(300px,1fr))] gap-3.5">
          {zones.map((z) => {
            const note = BELT_NOTES[z.id];
            const picked = z.id === zoneId;
            return (
              <label
                key={z.id}
                className={`block cursor-pointer rounded-2xl p-5 ${
                  picked
                    ? "border-2 border-rose-600 bg-rose-50"
                    : "border border-line bg-white hover:border-slate-300"
                }`}
                data-testid={`belt-${z.id}`}
              >
                <input
                  type="radio"
                  name="belt"
                  className="sr-only"
                  checked={picked}
                  onChange={() => edit(setZoneId)(z.id)}
                />
                <span className="flex items-start justify-between gap-2">
                  <span className="text-base font-bold">{z.name}</span>
                  {note && <Badge tone={note.tone}>{note.tag}</Badge>}
                </span>
                {note && (
                  <span className="mt-2 block text-sm leading-relaxed text-slate-600">
                    {note.text}
                  </span>
                )}
              </label>
            );
          })}
        </div>
      </fieldset>

      <div className="mt-4 flex flex-wrap items-end gap-3.5 rounded-2xl border border-line bg-white p-5">
        <label className="grid min-w-0 gap-1 text-xs text-slate-500">
          How thick
          <select
            aria-label="Fog effect"
            className="min-h-11 rounded-xl border border-slate-300 px-3 text-sm text-ink"
            value={effect}
            onChange={(e) => edit(setEffect)(e.target.value)}
          >
            {Object.keys(EFFECTS).map((k) => (
              <option key={k} value={k}>
                {EFFECT_LABELS[k]}
              </option>
            ))}
          </select>
        </label>
        <label className="grid min-w-0 gap-1 text-xs text-slate-500">
          Lasts
          <select
            aria-label="Fog lasts"
            className="min-h-11 rounded-xl border border-slate-300 px-3 text-sm text-ink"
            value={hours}
            onChange={(e) => edit(setHours)(Number(e.target.value))}
          >
            {[2, 4, 6, 10].map((h) => (
              <option key={h} value={h}>
                {h} hours
              </option>
            ))}
          </select>
        </label>
        <p className="min-w-0 flex-1 basis-60 text-sm text-slate-600">
          From {at(start)} to {at(end)}. Starting the day also starts the clock.
        </p>
        <div className="flex flex-wrap gap-2.5">
          <Button
            kind="secondary"
            disabled={props.busy || ended}
            onClick={() => void begin(false)}
            testId="start-without-fog"
          >
            No fog, just start
          </Button>
          <Button
            kind="danger"
            disabled={props.busy || ended || !zoneId}
            onClick={() => void begin(true)}
            testId="start-with-fog"
          >
            {props.busy
              ? "Starting…"
              : pending
                ? "Retry starting the day"
                : "Start the day with fog →"}
          </Button>
        </div>
      </div>
      {ended && (
        <p className="mt-3 text-sm text-amber-700">
          The simulated day is over. Reset the run from the clock to start
          again.
        </p>
      )}
    </main>
  );
}
