import { Badge, Button, Card, Label, LinkButton } from "../ui";

/**
 * The first screen: what FrostRoute is for, in one look, and the way in.
 * The figures are facts about this build, not claims about results.
 */
export function Overview(props: {
  hasRun: boolean;
  busy: boolean;
  notice?: string;
  error?: string;
  onStart: () => void;
}) {
  return (
    <main className="mx-auto max-w-[1240px] px-4 py-10 sm:px-8 sm:py-14">
      <div className="flex flex-wrap items-center gap-12">
        <div className="min-w-0 flex-[1_1_460px]">
          <Label className="text-blue-700">Winter freight recovery</Label>
          <h1 className="font-display mt-3 text-4xl leading-[1.05] font-bold tracking-tight sm:text-5xl">
            Fog just closed the expressway. Which delivery breaks, and what
            saves it?
          </h1>
          <p className="mt-5 max-w-xl text-lg leading-relaxed text-slate-600">
            FrostRoute follows a distributor&apos;s trucks on real North Indian
            roads. When fog hits, it shows which orders will miss their
            deadline, prices every way to recover in rupees, and lets the
            dispatcher approve one, safely.
          </p>
          <div className="mt-7 flex flex-wrap gap-3">
            {props.hasRun ? (
              <>
                <LinkButton to="live" testId="continue-run">
                  Continue your run →
                </LinkButton>
                <Button
                  kind="secondary"
                  disabled={props.busy}
                  onClick={props.onStart}
                  testId="start-run"
                >
                  {props.busy ? "Creating…" : "Start a new run"}
                </Button>
              </>
            ) : (
              <Button
                disabled={props.busy}
                onClick={props.onStart}
                testId="start-run"
              >
                {props.busy ? "Creating your run…" : "Start a demo run →"}
              </Button>
            )}
            <a href="#how" className="self-center text-sm">
              How it works
            </a>
          </div>
          <p className="mt-3 text-sm text-slate-500">
            Your own private run · nothing to install · expires in 24 hours
          </p>
          {props.notice && (
            <p className="mt-3 text-sm text-amber-700">{props.notice}</p>
          )}
          {props.error && (
            <p role="alert" className="mt-3 text-sm text-rose-700">
              {props.error}
            </p>
          )}
        </div>
        <div
          className="flex min-w-0 flex-[1_1_380px] flex-col gap-3"
          aria-hidden="true"
        >
          <Card tone="risk">
            <Label className="text-rose-800">Delivery at risk · example</Label>
            <p className="font-display mt-1.5 text-xl font-semibold">
              Lucknow city hospital · 100 cartons of blankets
            </p>
            <p className="mt-2 flex items-baseline gap-2">
              <span className="font-display text-5xl leading-none font-bold text-rose-700">
                63 min
              </span>
              <span className="text-rose-800">late · hard deadline 16:30</span>
            </p>
          </Card>
          <div className="flex items-center justify-between gap-3 rounded-2xl border border-line bg-white px-4 py-3.5">
            <div>
              <p className="font-semibold">Kanpur DC supplies the hospital</p>
              <p className="text-sm text-slate-600">
                Arrives 08:13 · ₹2,179 + unknown handling
              </p>
            </div>
            <Badge tone="ok">on time</Badge>
          </div>
          <div className="flex items-center justify-between gap-3 rounded-2xl border border-line bg-white px-4 py-3.5">
            <div>
              <p className="font-semibold">Wait at Agra until 11:00</p>
              <p className="text-sm text-slate-600">Arrives 17:33 · ₹683</p>
            </div>
            <Badge tone="bad">63 min late</Badge>
          </div>
        </div>
      </div>

      <section id="how" className="mt-16 scroll-mt-6">
        <h2 className="font-display text-3xl font-bold">How it works</h2>
        <div className="mt-5 grid grid-cols-[repeat(auto-fit,minmax(240px,1fr))] gap-4">
          {[
            [
              "01",
              "text-blue-700",
              "Watch the day",
              "Three trucks leave Delhi and Agra on a simulated clock. Positions, arrival times and stock update live.",
            ],
            [
              "02",
              "text-rose-600",
              "Drop fog on a road",
              "Pick a fog-prone stretch, how thick and how long. Every order it puts at risk turns red.",
            ],
            [
              "03",
              "text-emerald-700",
              "Decide with numbers",
              "Compare waiting, detours, another warehouse or a passing truck, each priced and timed. Approve one.",
            ],
          ].map(([n, colour, title, text]) => (
            <Card key={n}>
              <p className={`font-display text-3xl font-bold ${colour}`}>{n}</p>
              <p className="mt-1.5 text-lg font-semibold">{title}</p>
              <p className="mt-1.5 text-sm leading-relaxed text-slate-600">
                {text}
              </p>
            </Card>
          ))}
        </div>
      </section>

      <section className="mt-10 grid grid-cols-[repeat(auto-fit,minmax(200px,1fr))] gap-4">
        {[
          ["528 km", "of OSM-based roads, Delhi to Lucknow"],
          ["5", "recovery strategies compared"],
          ["1", "DynamoDB transaction per approval"],
          ["291", "automated tests"],
        ].map(([n, text]) => (
          <div key={text}>
            <p className="font-display text-3xl font-bold">{n}</p>
            <p className="text-sm text-slate-600">{text}</p>
          </div>
        ))}
      </section>
      <p className="mt-10 text-xs text-slate-500">
        The company, trucks and orders are invented; the example above is the
        engine&apos;s real result for the Agra–Etawah closure. Roads and
        distances: © OpenStreetMap contributors, routed by OSRM. Costs use
        published diesel, wage and toll rates.
      </p>
    </main>
  );
}
