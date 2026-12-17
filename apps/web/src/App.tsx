import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useState,
  type ReactNode,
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
import { forgetRun, loadSavedRun, saveRun, type SavedRun } from "./runStore";
import { NetworkPanel } from "./panels/NetworkPanel";
import { EventLog } from "./panels/EventLog";
import { FogPanel, type FogRequest } from "./panels/FogPanel";
import { StoryPanel } from "./panels/StoryPanel";
import {
  PlanCompare,
  type CompetingTake,
  type DecisionState,
  type PlanSelection,
  type PlansState,
} from "./panels/PlanCompare";
import { DecisionLog, type RefusedAttempt } from "./panels/DecisionLog";
import { clockAt } from "./format";
import { orderLines } from "./story";
import { RunControls, type Command } from "./RunControls";
import { sync, useLiveState, useWholeMinute, type Synced } from "./live";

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
      className={`rounded-full px-3 py-1 text-xs font-medium ${
        !health
          ? "bg-slate-100 text-slate-600"
          : ok
            ? "bg-emerald-100 text-emerald-800"
            : "bg-red-100 text-red-800"
      }`}
      title={apiBase || "same origin"}
    >
      {label}
    </span>
  );
}

/** A closed-by-default section for detail a first-time visitor can skip. */
function Fold(props: { title: string; testId: string; children: ReactNode }) {
  return (
    <details className="group" data-testid={props.testId}>
      <summary className="cursor-pointer rounded-2xl bg-white px-5 py-3 text-sm font-semibold shadow-sm select-none">
        {props.title}
      </summary>
      <div className="mt-3 grid min-w-0 gap-5">{props.children}</div>
    </details>
  );
}

function RunScreen(props: {
  synced: Synced;
  notice?: string;
  busy: boolean;
  onCommand: (c: Command) => void;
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
  const { synced } = props;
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

  async function compare(penalties: PenaltyOverride[]) {
    setPlans((p) => ({ ...p, busy: true, error: null }));
    setDecision({ busy: false, approved: null, refused: null });
    const result = await props.onPlans(penalties);
    if (result?.kind === "plans") {
      const first = result.proposal.orders[0]?.comparison;
      setPlans({ proposal: result.proposal, busy: false, error: null });
      // Start on the best plan, so the map shows it straight away.
      setSelected(
        first?.recommendedId
          ? { orderId: first.orderId, optionId: first.recommendedId }
          : null,
      );
    } else {
      setPlans((p) => ({
        ...p,
        busy: false,
        error: result && "detail" in result ? result.detail : null,
      }));
    }
  }

  /** Shows a proposal with its best plan picked, so the map previews it. */
  function show(proposal: PlanProposal, orderId?: string) {
    const c =
      proposal.orders.find((o) => o.comparison.orderId === orderId)
        ?.comparison ?? proposal.orders[0]?.comparison;
    setPlans({ proposal, busy: false, error: null });
    setSelected(
      c?.recommendedId
        ? { orderId: c.orderId, optionId: c.recommendedId }
        : null,
    );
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
      setPlans({ proposal: null, busy: false, error: null });
      setSelected(null);
      setDecision({
        busy: false,
        approved: result.result.receipt,
        refused: null,
      });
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

  return (
    <>
      <section className="mt-6 flex flex-wrap items-start justify-between gap-4 rounded-2xl bg-white p-5 shadow-sm">
        <div className="min-w-0">
          <h2 className="text-xl font-semibold">{run.title}</h2>
          <p className="mt-1 max-w-3xl text-sm text-slate-700">
            When winter fog slows trucks, FrostRoute shows which deliveries will
            miss their deadlines, by how much, and what each way to recover
            would cost. Press Play, add fog, and watch the orders.
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Run <code data-testid="run-id">{run.runId}</code> · expires{" "}
            {new Date(run.expiresAt).toLocaleString()}
          </p>
          <p className="mt-2 max-w-3xl text-xs text-slate-600">
            <span className="mr-1 rounded bg-amber-100 px-1.5 py-0.5 font-medium text-amber-800">
              Simulated
            </span>
            {run.provenance}
          </p>
        </div>
        <button
          className="cursor-pointer rounded-lg border border-slate-300 px-3 py-1.5 text-sm disabled:opacity-50"
          disabled={props.busy}
          onClick={props.onNewRun}
        >
          New run
        </button>
      </section>

      <div className="mt-5 grid min-w-0 grid-cols-1 gap-5">
        <RunControls
          run={run}
          minute={minute}
          busy={props.busy}
          onCommand={props.onCommand}
        />
        {props.notice && (
          <p role="alert" className="text-sm text-amber-700">
            {props.notice}
          </p>
        )}
        <StoryPanel
          run={run}
          live={live.snapshot}
          impacts={live.impacts}
          plans={
            <PlanCompare
              s={live.snapshot}
              stateVersion={run.stateVersion}
              minute={minute}
              atRisk={live.impacts
                .filter((i) => i.status === "threatened")
                .map((i) => i.orderId)}
              state={plans}
              selected={selected}
              onSelect={setSelected}
              onCompare={(penalties) => void compare(penalties)}
              what={what}
              at={at}
              decision={decision}
              runBusy={props.busy}
              onApprove={(optionId, accepted) =>
                void approve(optionId, accepted)
              }
              onCompetingOrder={(take) => void props.onCompetingOrder(take)}
            />
          }
        />
        <FogPanel
          run={run}
          live={live.snapshot}
          minute={minute}
          busy={props.busy}
          onFog={props.onFog}
        />
        <Suspense
          fallback={
            <div className="h-[460px] rounded-2xl bg-white p-4 text-sm text-slate-500 shadow-sm">
              Loading map…
            </div>
          }
        >
          <RunMap
            synced={synced}
            live={live.snapshot}
            impacts={live.impacts}
            minute={minute}
            preview={preview}
          />
        </Suspense>
        <EventLog run={run} live={live.snapshot} pending={live.pending} />
        <DecisionLog
          run={run}
          s={live.snapshot}
          refused={refused}
          what={what}
          at={at}
        />
        <Fold
          testId="network-details"
          title="Network details: stock ledger, warehouses, trucks, orders and shipments"
        >
          <NetworkPanel
            run={run}
            snapshot={live.snapshot}
            inventory={live.inventory}
            impacts={live.impacts}
            minute={minute}
          />
        </Fold>
      </div>
    </>
  );
}

export default function App() {
  const [state, setState] = useState<RunState>({ kind: "loading" });
  const [busy, setBusy] = useState(false);

  const open = useCallback(async (signal: AbortSignal, notice?: string) => {
    const saved = loadSavedRun();
    if (!saved) return setState({ kind: "none" });
    const result = await getRun(saved.runId, saved.token, signal);
    if (signal.aborted) return;
    if (result.kind === "run") {
      setState({ kind: "ready", synced: sync(result.run), saved, notice });
    } else if (result.kind === "gone") {
      forgetRun();
      setState({
        kind: "none",
        notice: `Your previous run is no longer available (${result.detail}).`,
      });
    } else setState({ kind: "error", detail: result.detail });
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
      return setState({ kind: "error", detail: result.detail });
    }
    const saved = {
      runId: result.created.run.runId,
      token: result.created.token,
    };
    saveRun(saved);
    setState({ kind: "ready", synced: sync(result.created.run), saved });
  }

  /** Sends a change to the run at its current version. True when it was applied. */
  async function change(
    send: (saved: SavedRun, expectedVersion: number) => Promise<CommandResult>,
  ): Promise<boolean> {
    if (state.kind !== "ready") return false;
    setBusy(true);
    const result = await send(state.saved, state.synced.run.stateVersion);
    setBusy(false);
    if (result.kind === "run") {
      setState({ ...state, synced: sync(result.run), notice: undefined });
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
      setState({ kind: "none", notice: result.detail });
    } else {
      setState({ ...state, notice: result.detail });
    }
    return false;
  }

  const command = (c: Command) =>
    change((saved, expectedVersion) =>
      sendClock(saved.runId, saved.token, { ...c, expectedVersion }),
    );

  /** Asks the server to rank plans for the run at the version on screen. */
  async function plans(
    penalties: PenaltyOverride[],
  ): Promise<PlansResult | null> {
    if (state.kind !== "ready") return null;
    const result = await requestPlans(state.saved.runId, state.saved.token, {
      expectedVersion: state.synced.run.stateVersion,
      ...(penalties.length ? { penalties } : {}),
    });
    if (result.kind === "conflict") {
      await open(
        new AbortController().signal,
        "This run changed in another tab. Showing the latest state; compare the plans again.",
      );
    } else if (result.kind === "gone") {
      forgetRun();
      setState({ kind: "none", notice: result.detail });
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
    if (state.kind !== "ready") return null;
    const body = {
      idempotencyKey: crypto.randomUUID(),
      optionId,
      expectedVersion: state.synced.run.stateVersion,
      ...(accepted.length ? { acceptedApprovals: accepted } : {}),
    };
    const send = () =>
      approvePlan(state.saved.runId, state.saved.token, planId, body);
    let result = await send();
    if (result.kind === "network") result = await send();
    if (result.kind === "approved") {
      setState({
        ...state,
        synced: sync(result.result.run),
        notice: undefined,
      });
    } else if (result.kind === "refused" && result.refusal.run) {
      setState({
        ...state,
        synced: sync(result.refusal.run),
        notice: undefined,
      });
    } else if (result.kind === "gone") {
      forgetRun();
      setState({ kind: "none", notice: result.detail });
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

  const addFog = (request: FogRequest) =>
    change((saved, expectedVersion) =>
      sendFog(saved.runId, saved.token, { ...request, expectedVersion }),
    );

  return (
    <main className="mx-auto min-h-screen max-w-6xl min-w-0 p-4 sm:p-8">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-xs font-semibold tracking-widest text-slate-500 uppercase">
            Winter freight recovery
          </p>
          <h1 className="text-3xl font-bold tracking-tight">FrostRoute</h1>
        </div>
        <HealthChip />
      </header>

      {state.kind === "loading" && (
        <p className="mt-10 text-slate-500">Opening your run…</p>
      )}

      {(state.kind === "none" || state.kind === "error") && (
        <section className="mt-8 max-w-xl rounded-2xl bg-white p-8 shadow-sm">
          <h2 className="text-xl font-semibold">Start a demo run</h2>
          <p className="mt-2 text-sm text-slate-600">
            You dispatch for a fictional distributor moving winter supplies on
            real roads from Delhi to Lucknow and Jaipur. Start the day, let fog
            hit the Yamuna Expressway, and see which deliveries it puts at risk.
          </p>
          <p className="mt-2 text-sm text-slate-600">
            A run is your own copy of the network: nobody else can see or change
            it, and it expires after 24 hours.
          </p>
          {state.kind === "none" && state.notice && (
            <p className="mt-3 text-sm text-amber-700">{state.notice}</p>
          )}
          {state.kind === "error" && (
            <p role="alert" className="mt-3 text-sm text-red-700">
              {state.detail}
            </p>
          )}
          <button
            className="mt-6 cursor-pointer rounded-lg bg-slate-900 px-4 py-2 text-sm text-white disabled:opacity-50"
            disabled={busy}
            onClick={startRun}
          >
            {busy ? "Creating…" : "Start a run"}
          </button>
        </section>
      )}

      {state.kind === "ready" && (
        <RunScreen
          key={state.synced.run.runId}
          synced={state.synced}
          notice={state.notice}
          busy={busy}
          onCommand={(c) => void command(c)}
          onFog={addFog}
          onPlans={plans}
          onApprove={approve}
          onCompetingOrder={competingOrder}
          onNewRun={() => {
            forgetRun();
            void startRun();
          }}
        />
      )}
    </main>
  );
}
