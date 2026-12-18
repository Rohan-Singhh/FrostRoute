import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  apiBase,
  approvePlan,
  createRun,
  fetchHealth,
  getRun,
  requestPlans,
  sendClock,
  sendCompetingOrder,
  sendEvent,
  sendFog,
  type ApproveResult,
  type CommandResult,
  type HealthResult,
  type PlansResult,
} from "./api";
import type {
  PenaltyOverride,
  PlanProposal,
} from "../../../packages/contracts/src/index";
import {
  forgetRun,
  loadSavedRun,
  saveCosts,
  saveRun,
  type SavedRun,
} from "./runStore";
import { NetworkPanel } from "./panels/NetworkPanel";
import { EventLog } from "./panels/EventLog";
import { FogPanel, type FogRequest } from "./panels/FogPanel";
import type { DayEvent } from "./events";
import {
  PenaltyWhatIf,
  firstToShow,
  type CompetingTake,
  type DecisionState,
  type PlanSelection,
  type PlansState,
} from "./panels/PlanCompare";
import { DecisionLog, type RefusedAttempt } from "./panels/DecisionLog";
import { clockAt } from "./format";
import { orderLines, ordersAtRisk } from "./story";
import { RunControls, type Command } from "./RunControls";
import { sync, useLiveState, useWholeMinute, type Synced } from "./live";
import { go, useRoute, type Route } from "./router";
import { TechDetails, TopBar } from "./ui";
import { Overview } from "./screens/Overview";
import { Scenario } from "./screens/Scenario";
import { Live } from "./screens/Live";
import { Fix, conflictFor } from "./screens/Fix";
import { Decisions } from "./screens/Decisions";
import { RECOVERY_CONTEXT } from "./costs";
import { shortId } from "./plans";
import { HowCosts } from "./panels/RecoveryPanel";
import { roadSourceLabel } from "./map/layers";

const STEP: Record<Route, number> = {
  overview: 1,
  scenario: 2,
  live: 3,
  plans: 4,
  decisions: 5,
};

// The map library is large; load it after the rest of the page.
const RunMap = lazy(() => import("./map/RunMap"));

const FIXTURE = "winter-corridor";

type RunState =
  | { kind: "loading" }
  | { kind: "none"; notice?: string }
  | { kind: "ready"; synced: Synced; saved: SavedRun; notice?: string }
  | { kind: "error"; detail: string };

function HealthChip() {
  const [health, setHealth] = useState<HealthResult | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    fetchHealth(controller.signal)
      .then(setHealth)
      .finally(() => clearTimeout(timer));
    return () => controller.abort();
  }, []);
  const ok = health?.kind === "health" && health.health.status === "ok";
  const label = !health
    ? "Checking API"
    : health.kind === "health" && ok
      ? `API connected · ${health.health.storage} · ${health.health.build}`
      : "API unavailable";
  return (
    <span
      role="status"
      className={`hidden rounded-full px-3 py-1 text-xs font-medium xl:inline ${
        !health
          ? "bg-slate-100 text-slate-600"
          : ok
            ? "bg-emerald-100 text-emerald-800"
            : "bg-rose-100 text-rose-800"
      }`}
      title={`${label} (${apiBase || "same origin"})`}
    >
      {label}
    </span>
  );
}

const MapFallback = ({ height }: { height: string }) => (
  <div
    className={`${height} rounded-2xl border border-line bg-white p-4 text-sm text-slate-500`}
  >
    Loading map…
  </div>
);

/** The screens of an open run. Plans and decisions live here, so they survive moving between screens. */
function RunWorkspace(props: {
  route: Route;
  synced: Synced;
  notice?: string;
  busy: boolean;
  onCommand: (c: Command) => void;
  onStartDay: (events: DayEvent[]) => Promise<boolean>;
  /** Stops the clock if it runs, and says whether it did. */
  onPause: () => Promise<boolean>;
  /** Starts the clock if it is stopped. */
  onResume: () => Promise<boolean>;
  onFog: (request: FogRequest) => Promise<boolean>;
  onPlans: (penalties: PenaltyOverride[]) => Promise<PlansResult | null>;
  onApprove: (
    planId: string,
    optionId: string,
    accepted: string[],
  ) => Promise<ApproveResult | null>;
  onCompetingOrder: (take: CompetingTake) => Promise<boolean>;
  onNewRun: () => void;
}) {
  const { synced, route } = props;
  const run = synced.run;
  const minute = useWholeMinute(synced);
  const live = useLiveState(run, minute);
  const [plans, setPlans] = useState<PlansState>({
    proposal: null,
    busy: false,
    error: null,
  });
  const [selected, setSelected] = useState<PlanSelection | null>(null);
  const [decision, setDecision] = useState<DecisionState>({
    busy: false,
    approved: null,
    refused: null,
  });
  // Refused approvals write nothing, so only this browser remembers them.
  const [refused, setRefused] = useState<RefusedAttempt[]>([]);
  const at = (m: number) => clockAt(m, run.clockStartLabel);
  const lines = orderLines(live.snapshot, live.impacts);
  const what = (id: string) => lines.find((l) => l.orderId === id)?.what ?? id;
  const atRisk = ordersAtRisk(run.receipts, live.impacts).map((i) => i.orderId);
  // The clock stops while a fix is chosen, so the plans on screen stay true
  // while they are read; it runs again once one is approved, or on Back.
  const pausedForFix = useRef(false);
  async function openFix() {
    go("plans");
    if (await props.onPause()) pausedForFix.current = true;
    await compare([]);
  }
  function leaveFix() {
    go("live");
    if (pausedForFix.current) {
      pausedForFix.current = false;
      void props.onResume();
    }
  }

  /** Shows a proposal opened on its first plan to show, so the map previews it. */
  function show(proposal: PlanProposal, orderId?: string) {
    const c =
      proposal.orders.find((o) => o.comparison.orderId === orderId)
        ?.comparison ?? proposal.orders[0]?.comparison;
    const first = c ? firstToShow(c) : null;
    setPlans({ proposal, busy: false, error: null });
    setSelected(c && first ? { orderId: c.orderId, optionId: first } : null);
  }

  async function compare(penalties: PenaltyOverride[]) {
    setPlans((p) => ({ ...p, busy: true, error: null }));
    setDecision({ busy: false, approved: null, refused: null });
    const result = await props.onPlans(penalties);
    if (result?.kind === "plans") show(result.proposal);
    else {
      setPlans((p) => ({
        ...p,
        busy: false,
        error: result && "detail" in result ? result.detail : null,
      }));
    }
  }

  async function approve(optionId: string, accepted: string[]) {
    const proposal = plans.proposal;
    if (!proposal) return;
    const option = proposal.orders
      .flatMap((o) => o.comparison.options)
      .find((o) => o.id === optionId);
    setDecision((d) => ({ ...d, busy: true }));
    const result = await props.onApprove(proposal.planId, optionId, accepted);
    if (result?.kind === "approved") {
      if (option) {
        saveCosts(result.result.receipt.receiptId, {
          lines: option.costs,
          totalPaise: option.totalPaise,
          partial: option.partial,
        });
      }
      setPlans({ proposal: null, busy: false, error: null });
      setSelected(null);
      setDecision({
        busy: false,
        approved: result.result.receipt,
        refused: null,
      });
      go("decisions");
      pausedForFix.current = false;
      // Step 5 watches the plan happen, so the clock runs again.
      void props.onResume();
    } else if (result?.kind === "refused") {
      const r = result.refusal;
      const attempt: RefusedAttempt = {
        key: r.requestId,
        minute,
        title: option?.title ?? optionId,
        requestId: r.requestId,
        message: r.error.message,
        reasons: r.reasons,
      };
      setRefused((list) => [...list, attempt]);
      if (r.fresh) show(r.fresh, option?.orderIds[0]);
      // The refusal is shown at the top of the options: bring it into view.
      window.scrollTo({ top: 0, behavior: "smooth" });
      setDecision({
        busy: false,
        approved: null,
        refused: { ...attempt, freshMinute: r.fresh?.minute ?? null },
      });
    } else {
      setDecision((d) => ({ ...d, busy: false }));
      setPlans((p) => ({
        ...p,
        error: result && "detail" in result ? result.detail : null,
      }));
    }
  }

  const picked = selected
    ? plans.proposal?.orders
        .find((o) => o.comparison.orderId === selected.orderId)
        ?.comparison.options.find((o) => o.id === selected.optionId)
    : undefined;
  const preview =
    picked && plans.proposal
      ? {
          option: picked,
          stops:
            plans.proposal.orders
              .find((o) => o.comparison.orderId === selected!.orderId)
              ?.stops.find((x) => x.optionId === picked.id)?.stops ?? [],
        }
      : null;

  const map = (height: string, withPreview: boolean) => (
    <Suspense fallback={<MapFallback height={height} />}>
      <RunMap
        synced={synced}
        live={live.snapshot}
        impacts={live.impacts}
        minute={minute}
        preview={withPreview ? preview : null}
        height={height}
      />
    </Suspense>
  );

  const log = (
    <DecisionLog
      run={run}
      s={live.snapshot}
      refused={refused}
      what={what}
      at={at}
    />
  );

  // The steps go in order: no plans before something is at risk, no "done"
  // before a plan is approved or the day's deliveries are in.
  const allDelivered =
    live.impacts.length > 0 && live.impacts.every((i) => i.delivered);
  const plansAllowed =
    atRisk.length > 0 ||
    plans.proposal !== null ||
    plans.busy ||
    decision.refused !== null;
  const doneAllowed = run.receipts.length > 0 || allDelivered;
  const shown: Route =
    route === "plans" && !plansAllowed
      ? "live"
      : route === "decisions" && !doneAllowed
        ? "live"
        : route;
  useEffect(() => {
    if (shown !== route) go(shown);
  }, [shown, route]);

  const runInfo = (
    <div className="rounded-2xl border border-line bg-white p-5 text-sm text-slate-600">
      <p className="font-semibold text-ink">About this run</p>
      <p className="mt-1">
        {run.provenance} {live.snapshot.roads.source}
      </p>
      <p className="mt-2">
        Run <code data-testid="run-id">{run.runId}</code> · expires{" "}
        {new Date(run.expiresAt).toLocaleString()} · state version{" "}
        {run.stateVersion} · <HealthChip />
      </p>
      <p className="mt-1">{roadSourceLabel(live.snapshot)}</p>
      <button
        type="button"
        className="mt-3 min-h-10 cursor-pointer rounded-xl border border-slate-300 px-4"
        disabled={props.busy}
        onClick={() => props.onCommand({ action: "reset" })}
      >
        Reset the day to 05:00
      </button>
    </div>
  );

  return (
    <>
      <TopBar
        step={STEP[shown]}
        clock={
          shown === "overview" || shown === "scenario" ? undefined : (
            <RunControls
              run={run}
              minute={minute}
              busy={props.busy}
              onCommand={props.onCommand}
              showReset={false}
            />
          )
        }
      />
      {props.notice && (
        <p
          role="alert"
          className="mx-auto max-w-[1440px] px-4 pt-4 text-sm text-amber-700 sm:px-8"
        >
          {props.notice}
        </p>
      )}

      {shown === "overview" && (
        <Overview
          hasRun
          busy={props.busy}
          onStart={props.onNewRun}
          onContinue={() =>
            go(
              run.receipts.length
                ? "decisions"
                : live.snapshot.disruptions.length || minute > 0
                  ? "live"
                  : "scenario",
            )
          }
        />
      )}

      {shown === "scenario" && (
        <Scenario
          run={run}
          live={live.snapshot}
          minute={minute}
          busy={props.busy}
          onStart={props.onStartDay}
          onBack={() => go("overview")}
        />
      )}

      {shown === "live" && (
        <Live
          run={run}
          live={live.snapshot}
          impacts={live.impacts}
          minute={minute}
          busy={props.busy}
          plansBusy={plans.busy}
          onOpenPlans={() => void openFix()}
          onAddFog={() => go("scenario")}
          onDone={() => go("decisions")}
          map={map("h-[440px] sm:h-[560px]", false)}
          tech={
            <>
              <EventLog run={run} live={live.snapshot} pending={live.pending} />
              <div className="rounded-2xl border border-line bg-white p-5">
                <FogPanel
                  run={run}
                  live={live.snapshot}
                  minute={minute}
                  busy={props.busy}
                  onFog={props.onFog}
                />
              </div>
              <NetworkPanel
                run={run}
                snapshot={live.snapshot}
                inventory={live.inventory}
                impacts={live.impacts}
                minute={minute}
              />
              {runInfo}
            </>
          }
        />
      )}

      {shown === "plans" && (
        <Fix
          s={live.snapshot}
          clockStartLabel={run.clockStartLabel}
          stateVersion={run.stateVersion}
          minute={minute}
          state={plans}
          selected={selected}
          onSelect={setSelected}
          onCompare={(penalties) => void compare(penalties)}
          decision={decision}
          runBusy={props.busy}
          onApprove={(optionId, accepted) => void approve(optionId, accepted)}
          onCompetingOrder={(take) => void props.onCompetingOrder(take)}
          onBack={leaveFix}
          paused={!run.clock.running}
          map={map("h-[420px] sm:h-[600px]", true)}
          tech={(option) => {
            const take = conflictFor(option);
            const p = plans.proposal;
            const place = (id: string) =>
              live.snapshot.locations.find((l) => l.id === id)?.name ?? id;
            return (
              <TechDetails>
                {take && (
                  <div className="rounded-2xl border border-line bg-white p-5 text-sm">
                    <p className="font-semibold">Safety check demo</p>
                    <p className="mt-1 text-slate-600">
                      <span className="mr-1 rounded bg-amber-100 px-1.5 py-0.5 font-medium text-amber-800">
                        Simulated
                      </span>
                      Another customer books {take.units} units at{" "}
                      {place(take.warehouseId)} first, as if a second dispatcher
                      got there before you. Then approve: the app checks again,
                      refuses the old option and shows fresh ones.
                    </p>
                    <button
                      type="button"
                      className="mt-3 min-h-10 cursor-pointer rounded-xl border border-slate-300 px-4 disabled:opacity-50"
                      disabled={props.busy}
                      onClick={() => void props.onCompetingOrder(take)}
                      data-testid="competing-order"
                    >
                      Another order takes {take.units} units at{" "}
                      {place(take.warehouseId)}
                    </button>
                  </div>
                )}
                {p && p.orders.length > 0 && (
                  <div className="rounded-2xl border border-line bg-white p-5">
                    <PenaltyWhatIf
                      key={p.planId}
                      s={live.snapshot}
                      orderIds={p.orders.map((o) => o.comparison.orderId)}
                      current={p.penalties}
                      busy={plans.busy}
                      what={what}
                      onCompare={(penalties) => void compare(penalties)}
                    />
                  </div>
                )}
                {p && (
                  <div
                    className="rounded-2xl border border-line bg-white p-5 text-sm text-slate-600"
                    data-testid="plan-meta"
                  >
                    <p className="font-semibold text-ink">
                      How the options are ranked
                    </p>
                    <p className="mt-1">
                      Every kind of plan is worked out on the server from the
                      same copy of the run: waiting, other roads, another
                      warehouse, a passing truck and a split order. Plans that
                      break a hard rule are ruled out with their reasons. The
                      rest are ranked by priority orders left undelivered, then
                      extra cost, then lateness, then a fixed ID, so the same
                      input always gives the same order. The option shown first
                      is the earliest that keeps every deadline, when there is
                      one; &quot;Lowest cost&quot; marks the engine&apos;s
                      top-ranked plan.
                    </p>
                    <p className="mt-2 [overflow-wrap:anywhere]">
                      Plan set <code>{shortId(p.planId)}</code> · worked out at{" "}
                      {at(p.minute)} from state version {p.stateVersion} ·{" "}
                      {p.evaluated} evaluated · valid until{" "}
                      {new Date(p.expiresAt).toLocaleTimeString()} · request{" "}
                      <code>{p.requestId}</code>
                    </p>
                  </div>
                )}
                <div className="rounded-2xl border border-line bg-white p-5">
                  <HowCosts card={RECOVERY_CONTEXT.rates} s={live.snapshot} />
                </div>
              </TechDetails>
            );
          }}
        />
      )}

      {shown === "decisions" && (
        <Decisions
          run={run}
          live={live.snapshot}
          impacts={live.impacts}
          minute={minute}
          busy={props.busy}
          onStartOver={props.onNewRun}
          onPlay={() => void props.onResume()}
          onFixNext={atRisk.length ? () => void openFix() : null}
          map={map("h-[380px] sm:h-[560px]", false)}
          log={
            <>
              {log}
              <EventLog run={run} live={live.snapshot} pending={live.pending} />
              {runInfo}
            </>
          }
        />
      )}
    </>
  );
}

export default function App() {
  const route = useRoute();
  const [state, setState] = useState<RunState>({ kind: "loading" });
  const [busy, setBusy] = useState(false);
  // The state as of the last command, so commands sent back to back each
  // carry the version the one before produced, not the one on screen.
  const latest = useRef(state);
  latest.current = state;
  const update = (next: RunState) => {
    latest.current = next;
    setState(next);
  };

  const open = useCallback(async (signal: AbortSignal, notice?: string) => {
    const saved = loadSavedRun();
    if (!saved) return update({ kind: "none" });
    const result = await getRun(saved.runId, saved.token, signal);
    if (signal.aborted) return;
    if (result.kind === "run") {
      update({ kind: "ready", synced: sync(result.run), saved, notice });
    } else if (result.kind === "gone") {
      forgetRun();
      update({
        kind: "none",
        notice: `Your previous run is no longer available (${result.detail}).`,
      });
    } else update({ kind: "error", detail: result.detail });
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void open(controller.signal);
    return () => controller.abort();
  }, [open]);

  async function startRun() {
    setBusy(true);
    const result = await createRun(FIXTURE);
    setBusy(false);
    if (result.kind === "error") {
      return update({ kind: "error", detail: result.detail });
    }
    const saved = {
      runId: result.created.run.runId,
      token: result.created.token,
    };
    saveRun(saved);
    update({ kind: "ready", synced: sync(result.created.run), saved });
    go("scenario");
  }

  /** Sends a change to the run at its latest version. True when it was applied. */
  async function change(
    send: (saved: SavedRun, expectedVersion: number) => Promise<CommandResult>,
  ): Promise<boolean> {
    const current = latest.current;
    if (current.kind !== "ready") return false;
    setBusy(true);
    const result = await send(current.saved, current.synced.run.stateVersion);
    setBusy(false);
    if (result.kind === "run") {
      update({ ...current, synced: sync(result.run), notice: undefined });
      return true;
    }
    if (result.kind === "conflict") {
      // Another tab moved the run on: show its state and let the user retry.
      await open(
        new AbortController().signal,
        "This run changed in another tab. Showing the latest state; try again.",
      );
    } else if (result.kind === "gone") {
      forgetRun();
      update({ kind: "none", notice: result.detail });
    } else {
      update({ ...current, notice: result.detail });
    }
    return false;
  }

  const command = (c: Command) =>
    change((saved, expectedVersion) =>
      sendClock(saved.runId, saved.token, { ...c, expectedVersion }),
    );

  const addEvent = (request: DayEvent) =>
    request.kind === "fog" || request.kind === "accident"
      ? addFog(request)
      : change((saved, expectedVersion) =>
          sendEvent(saved.runId, saved.token, { ...request, expectedVersion }),
        );

  const addFog = (request: FogRequest) =>
    change((saved, expectedVersion) =>
      sendFog(saved.runId, saved.token, { ...request, expectedVersion }),
    );

  /** The scenario screen's button: the fog first, then the clock, then the live view. */
  async function startDay(fog: DayEvent[]): Promise<boolean> {
    // One at a time: each change carries the version the one before produced.
    // A retry resends the same event IDs, which the API treats as done.
    for (const f of fog) if (!(await addEvent(f))) return false;
    // The page always runs the day at one hour a second.
    const set = latest.current;
    if (set.kind === "ready" && set.synced.run.clock.speed !== 60) {
      if (!(await command({ action: "speed", speed: 60 }))) return false;
    }
    const now = latest.current;
    if (now.kind === "ready" && !now.synced.run.clock.running) {
      if (!(await command({ action: "play" }))) return false;
    }
    go("live");
    return true;
  }

  /** Asks the server to rank plans for the run at its latest version. */
  async function plans(
    penalties: PenaltyOverride[],
  ): Promise<PlansResult | null> {
    const current = latest.current;
    if (current.kind !== "ready") return null;
    const result = await requestPlans(
      current.saved.runId,
      current.saved.token,
      {
        expectedVersion: current.synced.run.stateVersion,
        ...(penalties.length ? { penalties } : {}),
      },
    );
    if (result.kind === "conflict") {
      await open(
        new AbortController().signal,
        "This run changed in another tab. Showing the latest state; compare the plans again.",
      );
    } else if (result.kind === "gone") {
      forgetRun();
      update({ kind: "none", notice: result.detail });
    }
    return result;
  }

  /**
   * Approves one plan of a stored proposal. A new idempotency key per click;
   * if the request may not have reached the server, it is sent once more
   * with the same key, which the server applies at most once.
   */
  async function approve(
    planId: string,
    optionId: string,
    accepted: string[],
  ): Promise<ApproveResult | null> {
    const current = latest.current;
    if (current.kind !== "ready") return null;
    const body = {
      idempotencyKey: crypto.randomUUID(),
      optionId,
      expectedVersion: current.synced.run.stateVersion,
      ...(accepted.length ? { acceptedApprovals: accepted } : {}),
    };
    const send = () =>
      approvePlan(current.saved.runId, current.saved.token, planId, body);
    let result = await send();
    if (result.kind === "network") result = await send();
    if (result.kind === "approved") {
      update({
        ...current,
        synced: sync(result.result.run),
        notice: undefined,
      });
    } else if (result.kind === "refused" && result.refusal.run) {
      update({
        ...current,
        synced: sync(result.refusal.run),
        notice: undefined,
      });
    } else if (result.kind === "gone") {
      forgetRun();
      update({ kind: "none", notice: result.detail });
    }
    return result;
  }

  /** The conflict demo: a simulated order from another customer takes stock first. */
  const competingOrder = (take: CompetingTake) =>
    change((saved, expectedVersion) =>
      sendCompetingOrder(saved.runId, saved.token, {
        eventId: crypto.randomUUID(),
        kind: "competing-order",
        ...take,
        expectedVersion,
      }),
    );

  const newRun = () => {
    forgetRun();
    void startRun();
  };

  if (state.kind === "ready") {
    return (
      <RunWorkspace
        key={state.synced.run.runId}
        route={route}
        synced={state.synced}
        notice={state.notice}
        busy={busy}
        onCommand={(c) => void command(c)}
        onStartDay={startDay}
        onPause={async () => {
          const now = latest.current;
          if (now.kind !== "ready" || !now.synced.run.clock.running) {
            return false;
          }
          return command({ action: "pause" });
        }}
        onResume={async () => {
          const now = latest.current;
          if (now.kind !== "ready" || now.synced.run.clock.running) {
            return true;
          }
          return command({ action: "play" });
        }}
        onFog={addFog}
        onPlans={plans}
        onApprove={approve}
        onCompetingOrder={competingOrder}
        onNewRun={newRun}
      />
    );
  }

  return (
    <>
      <TopBar step={1} />
      {state.kind === "loading" ? (
        <p className="mx-auto max-w-[1240px] px-8 py-10 text-slate-500">
          Opening your run…
        </p>
      ) : (
        <Overview
          hasRun={false}
          busy={busy}
          notice={
            state.kind === "none"
              ? (state.notice ??
                (route !== "overview"
                  ? "Start a run first: it creates your own copy of the network."
                  : undefined))
              : undefined
          }
          error={state.kind === "error" ? state.detail : undefined}
          onStart={() => void startRun()}
        />
      )}
    </>
  );
}
