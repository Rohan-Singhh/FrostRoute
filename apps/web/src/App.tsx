import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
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
import { clockMoving, knownAt } from "../../../packages/engine/src/index";
import {
  forgetRun,
  freshEvents,
  loadDayEvents,
  loadDelayCosts,
  loadSavedRun,
  saveCosts,
  saveDayEvents,
  saveDelayCosts,
  saveRun,
  type SavedRun,
} from "./runStore";
import { NetworkPanel } from "./panels/NetworkPanel";
import { EventLog } from "./panels/EventLog";
import { FogPanel, type FogRequest } from "./panels/FogPanel";
import type { DayEvent } from "./events";
import {
  PenaltyWhatIf,
  type CompetingTake,
  type DecisionState,
  type PlanSelection,
  type PlansState,
} from "./panels/PlanCompare";
import { DecisionLog, type RefusedAttempt } from "./panels/DecisionLog";
import { clockAt } from "./format";
import { orderLines, ordersAtRisk, stopFor, withoutRecovery } from "./story";
import { dayOutcome } from "./status";
import { firstChoice } from "./policy";
import { RunControls, type Command } from "./RunControls";
import {
  minuteNow,
  sync,
  useLiveState,
  useWholeMinute,
  type Synced,
} from "./live";
import { go, useRoute, type Route } from "./router";
import { TechDetails, TopBar } from "./ui";
import { Overview } from "./screens/Overview";
import { Scenario } from "./screens/Scenario";
import { Live } from "./screens/Live";
import { Fix, conflictFor } from "./screens/Fix";
import { Decisions } from "./screens/Decisions";
import { RECOVERY_CONTEXT, delayCostsAt } from "./costs";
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

/**
 * How the clock moves on, always from an explicit button:
 * - story: to the next stop (a decision, or the last delivery); stays put
 *   when a decision is needed now;
 * - past-decisions: the same, but orders needing a decision now are left as
 *   they are ("Continue without intervention");
 * - rest: the rest of the day, with no stop.
 */
export type PlayMode = "story" | "past-decisions" | "rest";

/** The screens of an open run. Plans and decisions live here, so they survive moving between screens. */
function RunWorkspace(props: {
  route: Route;
  synced: Synced;
  notice?: string;
  busy: boolean;
  onCommand: (c: Command) => void;
  onStartDay: (events: DayEvent[], fixture?: string) => Promise<boolean>;
  /** Stops the clock if it moves, and says whether it did. */
  onPause: () => Promise<boolean>;
  /** Moves the clock on: only ever called from a button. */
  onPlay: (mode: PlayMode) => Promise<boolean>;
  /** Resets the run and adds the day's events again, then stops at the decision. */
  onReplay: () => Promise<boolean>;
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
  // From the same whole minute the page shows (not a fresh Date.now()), so
  // "stopped" and the state at the stop arrive in one render: false once the
  // clock reaches its stop or the end of the day.
  const moving =
    run.clock.running &&
    minute <
      Math.min(run.horizonMinute, run.clock.untilMinute ?? run.horizonMinute);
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
  // Replay needs the day's events, kept by this browser, and a run with no
  // approval yet (a reset keeps receipts as history).
  const canReplay = useMemo(
    () => run.receipts.length === 0 && loadDayEvents(run.runId) !== null,
    [run],
  );
  const replay = canReplay ? () => void props.onReplay() : null;

  // The clock stops while a fix is chosen, so the plans on screen stay true
  // while they are read. Only Approve or an explicit play moves it again:
  // Back leaves it stopped.
  async function openFix() {
    go("plans");
    await props.onPause();
    await compare([]);
  }

  // A refresh (or a link) that opens on the options: work them out again,
  // with the clock still held, so the step is not left empty.
  // Only when the page opens: moving to this step goes through openFix.
  const reopened = useRef(false);
  const opensOnPlans = route === "plans" && atRisk.length > 0;
  useEffect(() => {
    if (reopened.current) return;
    reopened.current = true;
    if (opensOnPlans) void openFix();
  });

  // When the clock reaches the end of the story (every delivery in), show
  // the result. Only on that change: moving between screens never navigates.
  const wasMoving = useRef(moving);
  const finished = dayOutcome(
    run,
    live.snapshot,
    live.impacts,
    minute,
  ).finished;
  useEffect(() => {
    if (wasMoving.current && !moving && finished && route === "live") {
      go("decisions");
    }
    wasMoving.current = moving;
  }, [moving, finished, route]);

  /**
   * Shows a proposal. With `pick`, the delivery policy's first choice is
   * selected, so the map previews it; when no plan meets a must-meet
   * deadline, or after a refusal, nothing is selected for the dispatcher.
   */
  function show(proposal: PlanProposal, orderId?: string, pick = true) {
    const c =
      proposal.orders.find((o) => o.comparison.orderId === orderId)
        ?.comparison ?? proposal.orders[0]?.comparison;
    const first = c
      ? firstChoice(live.snapshot, c, run.clockStartLabel).optionId
      : null;
    setPlans({ proposal, busy: false, error: null });
    setSelected(
      pick && c && first ? { orderId: c.orderId, optionId: first } : null,
    );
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
    const orderPlans = proposal.orders.find((o) =>
      o.comparison.options.some((x) => x.id === optionId),
    );
    // What waiting would give, kept with the receipt for the day's result.
    const waiting = orderPlans ? withoutRecovery(orderPlans, live.impacts) : [];
    setDecision((d) => ({ ...d, busy: true }));
    const result = await props.onApprove(proposal.planId, optionId, accepted);
    if (result?.kind === "approved") {
      if (option) {
        saveCosts(result.result.receipt.receiptId, {
          lines: option.costs,
          totalPaise: option.totalPaise,
          partial: option.partial,
          waiting,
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
      // Step 5 watches the plan happen: the clock runs until the recovered
      // order is delivered (or the next decision), then stops.
      void props.onPlay("story");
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
      // Fresh plans, but nothing chosen for the dispatcher: they choose again.
      if (r.fresh) show(r.fresh, option?.orderIds[0], false);
      else setSelected(null);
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
              moving={moving}
              busy={props.busy}
              onCommand={props.onCommand}
              onPlay={() => void props.onPlay("past-decisions")}
              // The plans on screen are true at this minute: only Approve
              // moves the clock on from here.
              canResume={shown !== "plans"}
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
          moving={moving}
          busy={props.busy}
          plansBusy={plans.busy}
          onOpenPlans={() => void openFix()}
          onContinueWithout={() => void props.onPlay("past-decisions")}
          onPlay={() => void props.onPlay("past-decisions")}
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
          onBack={() => go("live")}
          paused={!moving}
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
                      Another customer books {take.units} cartons at{" "}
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
                      Another order takes {take.units} cartons at{" "}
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
                      input always gives the same order. Which plan is shown
                      first follows the order&apos;s deadline: for a hard
                      deadline, the cheapest plan that arrives on time; for a
                      soft one, the lowest total cost with the late penalty
                      counted.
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
          moving={moving}
          busy={props.busy}
          onStartOver={props.onNewRun}
          onPlay={() => void props.onPlay("past-decisions")}
          onContinueDay={() => void props.onPlay("rest")}
          onReplay={replay}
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
    if (await replaceRun(FIXTURE)) go("scenario");
  }

  /** A new run of `fixture`, kept as this browser's run. True when created. */
  async function replaceRun(fixture: string): Promise<boolean> {
    setBusy(true);
    const result = await createRun(fixture);
    setBusy(false);
    if (result.kind === "error") {
      // Keep the run on screen if there is one: only the new one failed.
      const now = latest.current;
      update(
        now.kind === "ready"
          ? { ...now, notice: result.detail }
          : { kind: "error", detail: result.detail },
      );
      return false;
    }
    const saved = {
      runId: result.created.run.runId,
      token: result.created.token,
    };
    saveRun(saved);
    update({ kind: "ready", synced: sync(result.created.run), saved });
    return true;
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

  const movingNow = (synced: Synced) =>
    clockMoving(synced.run.clock, Date.now() + synced.offsetMs);

  /**
   * Moves the clock on to the next stop of the story (see PlayMode). The
   * server stops the clock exactly at that minute, so a decision is never
   * passed while someone reads.
   */
  async function play(mode: PlayMode): Promise<boolean> {
    const set = latest.current;
    if (set.kind !== "ready") return false;
    // The page always runs the day at one hour a second.
    if (set.synced.run.clock.speed !== 60) {
      if (!(await command({ action: "speed", speed: 60 }))) return false;
    }
    const now = latest.current;
    if (now.kind !== "ready") return false;
    const run = now.synced.run;
    const minute = minuteNow(now.synced);
    if (minute >= run.horizonMinute) return true;
    if (mode === "past-decisions" && !movingNow(now.synced)) {
      // Continuing without a fix: keep what the delay costs, so the day's
      // result can show it (the run is settled at this minute while held).
      const recovered = new Set(run.receipts.flatMap((r) => r.orderIds));
      // Only what the dispatcher knows now: a breakdown still ahead is not
      // part of the cost of continuing.
      const fresh = delayCostsAt(
        knownAt(run.snapshot, run.settledMinute),
        run.settledMinute,
        recovered,
      );
      if (fresh.length) {
        const kept = loadDelayCosts(run.runId).filter(
          (c) => !fresh.some((f) => f.orderId === c.orderId),
        );
        saveDelayCosts(run.runId, [...kept, ...fresh]);
      }
    }
    const stop =
      mode === "rest" ? null : stopFor(run, minute, mode === "past-decisions");
    if (stop && stop.minute <= Math.floor(minute)) {
      // A decision is needed now: hold the clock there.
      return movingNow(now.synced) ? command({ action: "pause" }) : true;
    }
    return command(
      stop ? { action: "play", untilMinute: stop.minute } : { action: "play" },
    );
  }

  /**
   * The scenario screen's button: the events, then the clock to the first
   * decision (or the end of a clear day), then the live view.
   */
  async function startDay(
    events: DayEvent[],
    fixture?: string,
  ): Promise<boolean> {
    // A day on another network (the handover day, or back from it) starts
    // on a new run of that network.
    const was = latest.current;
    if (
      fixture &&
      was.kind === "ready" &&
      was.synced.run.fixtureId !== fixture
    ) {
      if (!(await replaceRun(fixture))) return false;
    }
    // One at a time: each change carries the version the one before produced.
    // A retry resends the same event IDs, which the API treats as done.
    const before = latest.current;
    // Started: events were added, or the clock has moved (a clear day played).
    const started =
      before.kind === "ready" &&
      (before.synced.run.snapshot.disruptions.length > 0 ||
        minuteNow(before.synced) > 0);
    // Coming back to this step before any plan is approved means choosing
    // the day again: start it afresh, so the same fog is never added twice.
    if (started && before.synced.run.receipts.length === 0) {
      if (!(await command({ action: "reset" }))) return false;
      saveDelayCosts(before.synced.run.runId, []);
    }
    // After an approval, new events join the day's, so a replay rebuilds
    // the same day.
    const kept =
      started && before.synced.run.receipts.length > 0
        ? (loadDayEvents(before.synced.run.runId) ?? [])
        : [];
    for (const e of events) if (!(await addEvent(e))) return false;
    const now = latest.current;
    if (now.kind === "ready") {
      saveDayEvents(now.synced.run.runId, [...kept, ...events]);
    }
    if (!(await play("story"))) return false;
    go("live");
    return true;
  }

  /** Back to the decision: reset the day, add the same events, stop there. */
  async function replay(): Promise<boolean> {
    const now = latest.current;
    if (now.kind !== "ready") return false;
    const events = loadDayEvents(now.synced.run.runId);
    if (!events) return false;
    if (!(await command({ action: "reset" }))) return false;
    saveDelayCosts(now.synced.run.runId, []);
    // New IDs: the API would treat the old ones as already done.
    const fresh = freshEvents(events);
    for (const e of fresh) if (!(await addEvent(e))) return false;
    saveDayEvents(now.synced.run.runId, fresh);
    if (!(await play("story"))) return false;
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
          if (now.kind !== "ready" || !movingNow(now.synced)) return false;
          return command({ action: "pause" });
        }}
        onPlay={play}
        onReplay={replay}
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
