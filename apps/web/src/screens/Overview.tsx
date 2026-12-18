import roads from "../../../../data/roads.json";
import fog from "../../../../data/scenarios/fog.json";
import network from "../../../../data/network.json";
import { bigButton } from "../ui";

/** A light drawing of the real corridor for the first screen, before any run exists. */
function CorridorSketch() {
  const points = roads.edges.flatMap((e) => e.coordinates);
  const lngs = points.map((p) => p[0]!);
  const lats = points.map((p) => p[1]!);
  const lo = Math.min(...lngs) - 0.25;
  const hi = Math.max(...lngs) + 0.25;
  const la = Math.min(...lats) - 0.25;
  const ha = Math.max(...lats) + 0.25;
  const W = 1000;
  const H = Math.round((W * (ha - la)) / ((hi - lo) * 0.89));
  const x = (lng: number) => ((lng - lo) / (hi - lo)) * W;
  const y = (lat: number) => ((ha - lat) / (ha - la)) * H;
  const path = (cs: number[][]) =>
    cs
      .filter((_, i) => i % 4 === 0 || i === cs.length - 1)
      .map(
        (p, i) =>
          `${i ? "L" : "M"}${x(p[0]!).toFixed(0)} ${y(p[1]!).toFixed(0)}`,
      )
      .join(" ");
  const main = new Set(
    network.snapshot.shipments.find((s) => s.id === "SHP-1")?.route ?? [],
  );
  const closed = fog.zones.find((z) => z.id === "FOG-AGE");
  const closedRoads = new Set(["E-B-H"]);
  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      className="block h-auto w-full"
      role="img"
      aria-label="The Delhi to Lucknow corridor, with fog closing the road after Agra"
    >
      {closed && (
        <path
          d={`${path(closed.polygon)} Z`}
          fill="#e11d48"
          fillOpacity={0.12}
          stroke="#e11d48"
          strokeDasharray="6 4"
        />
      )}
      {roads.edges
        .filter((e) => !main.has(e.id))
        .map((e) => (
          <path
            key={e.id}
            d={path(e.coordinates)}
            fill="none"
            stroke="#cbd5e1"
            strokeWidth={2.5}
            strokeLinecap="round"
          />
        ))}
      {roads.edges
        .filter((e) => main.has(e.id))
        .map((e) => (
          <path
            key={e.id}
            d={path(e.coordinates)}
            fill="none"
            stroke={closedRoads.has(e.id) ? "#e11d48" : "#2563eb"}
            strokeWidth={4.5}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        ))}
      {network.snapshot.locations.map((l) => (
        <g key={l.id}>
          <circle
            cx={x(l.lng)}
            cy={y(l.lat)}
            r={6}
            fill={l.kind === "customer" ? "#059669" : "#0f172a"}
            stroke="#fff"
            strokeWidth={2.5}
          />
          <text
            x={x(l.lng) + (l.id === "CUST-C" || l.id === "WH-D" ? -10 : 10)}
            y={y(l.lat) + (l.id === "WH-D" ? 24 : -12)}
            textAnchor={l.id === "CUST-C" || l.id === "WH-D" ? "end" : "start"}
            fontSize={15}
            fontWeight={600}
            fill="#0f172a"
            paintOrder="stroke"
            stroke="#fff"
            strokeWidth={5}
            strokeLinejoin="round"
          >
            {l.name}
          </text>
        </g>
      ))}
    </svg>
  );
}

/** The first step: what this is, in a sentence, and the way in. */
export function Overview(props: {
  hasRun: boolean;
  busy: boolean;
  notice?: string;
  error?: string;
  onStart: () => void;
  onContinue?: () => void;
}) {
  return (
    <main className="mx-auto max-w-[1240px] px-4 py-10 sm:px-8 sm:py-14">
      <div className="flex flex-wrap items-center gap-12">
        <div className="min-w-0 flex-[1_1_420px]">
          <p className="inline-flex items-center gap-2 rounded-full bg-blue-50 px-3 py-1.5 text-sm font-semibold text-blue-700">
            Winter fog, North India
          </p>
          <h1 className="font-display mt-4 text-4xl leading-[1.06] font-bold tracking-tight sm:text-[46px]">
            Fog closed the road.
            <br />
            Will the delivery make it?
          </h1>
          <div
            className="mt-5 max-w-lg space-y-1 text-lg leading-relaxed text-slate-700"
            data-testid="overview-intro"
          >
            <p>See a hospital delivery put at risk by winter fog.</p>
            <p>
              Compare the plans to save it, with the time and cost of each, and
              decide which to approve.
            </p>
          </div>
          <div className="mt-8 flex flex-wrap items-center gap-4">
            {props.hasRun && props.onContinue ? (
              <>
                <button
                  type="button"
                  className={bigButton()}
                  onClick={props.onContinue}
                  data-testid="continue-run"
                >
                  Continue where you left off →
                </button>
                <button
                  type="button"
                  className="min-h-12 cursor-pointer rounded-2xl border border-slate-300 bg-white px-5 font-semibold disabled:opacity-50"
                  disabled={props.busy}
                  onClick={props.onStart}
                  data-testid="start-run"
                >
                  {props.busy ? "Starting…" : "Start over"}
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className={bigButton()}
                  disabled={props.busy}
                  onClick={props.onStart}
                  data-testid="start-run"
                >
                  {props.busy ? "Starting…" : "Start →"}
                </button>
                <span className="text-sm text-slate-500">
                  About 2 minutes · nothing to install
                </span>
              </>
            )}
          </div>
          {props.notice && (
            <p className="mt-4 text-sm text-amber-700">{props.notice}</p>
          )}
          {props.error && (
            <p role="alert" className="mt-4 text-sm text-rose-700">
              {props.error}
            </p>
          )}
        </div>
        <div className="relative min-w-0 flex-[1_1_440px]" aria-hidden="true">
          <div className="rounded-2xl border border-line bg-white p-3">
            <CorridorSketch />
          </div>
          <div className="absolute bottom-6 -left-2 rounded-2xl border border-rose-200 bg-white px-4 py-3 shadow-xl sm:-left-4">
            <p className="text-sm font-bold text-rose-800">HOSPITAL DELIVERY</p>
            <p className="font-display text-2xl font-bold text-rose-700">
              1 h 3 min late
            </p>
          </div>
          <div className="absolute top-5 -right-2 rounded-2xl border border-emerald-200 bg-white px-4 py-3 shadow-xl sm:-right-4">
            <p className="text-sm font-bold text-emerald-700">ON-TIME FIX</p>
            <p className="text-sm font-semibold">Send from Kanpur instead</p>
          </div>
        </div>
      </div>

      <div className="mt-14 grid grid-cols-[repeat(auto-fit,minmax(240px,1fr))] gap-4">
        {[
          [
            "1. A delivery at risk",
            "Fog or a breakdown makes the hospital's blankets late.",
            "text-rose-600",
          ],
          [
            "2. The options",
            "Each plan shows when it arrives and what it costs.",
            "text-amber-600",
          ],
          [
            "3. Your decision",
            "Choose a plan, approve it and watch it happen.",
            "text-emerald-600",
          ],
        ].map(([title, text, colour]) => (
          <div
            key={title}
            className="rounded-2xl border border-line bg-white p-5"
          >
            <p className={`font-bold ${colour}`}>{title}</p>
            <p className="mt-1 text-sm text-slate-600">{text}</p>
          </div>
        ))}
      </div>

      <section className="mt-10" data-testid="whats-real">
        <p className="text-xs font-bold tracking-wide text-slate-500 uppercase">
          What&apos;s real here
        </p>
        <div className="mt-3 grid grid-cols-[repeat(auto-fit,minmax(240px,1fr))] gap-4">
          {[
            [
              "Real roads",
              "The Delhi–Lucknow corridor from OpenStreetMap, routed with OSRM: real distances and drive times for every stretch.",
            ],
            [
              "Real rates, with sources",
              "Diesel, highway tolls and driver wages from published figures. Every rupee shows its sum and links to its source; a cost with no source stays unknown.",
            ],
            [
              "Runs on AWS",
              "The API runs on Lambda and the state lives in DynamoDB. Each approval is one transaction, checked again against the latest state, so a stale plan is refused.",
            ],
            [
              "Simulated, and says so",
              "The trucks, stock and orders belong to a fictional distributor, and the clock is simulated time you can speed up.",
            ],
          ].map(([title, text]) => (
            <div key={title} className="border-l-2 border-ink pl-4">
              <p className="font-bold">{title}</p>
              <p className="mt-1 text-sm text-slate-600">{text}</p>
            </div>
          ))}
        </div>
      </section>
    </main>
  );
}
