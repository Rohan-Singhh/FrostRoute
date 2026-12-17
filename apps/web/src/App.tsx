import { useEffect, useState } from "react";
import { apiBase, fetchHealth, type HealthResult } from "./api";

type View = { kind: "checking" } | HealthResult;

const reasonText: Record<string, string> = {
  "version-record-missing": "The version record has not been seeded yet.",
  "version-record-invalid": "The stored version record is malformed.",
  "storage-unreachable": "The API could not read its table.",
};

export default function App() {
  const [view, setView] = useState<View>({ kind: "checking" });
  const [attempt, retry] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    let active = true;
    fetchHealth(controller.signal)
      .then((result) => {
        if (active) setView(result);
      })
      .finally(() => clearTimeout(timer));
    return () => {
      active = false;
      clearTimeout(timer);
      controller.abort();
    };
  }, [attempt]);

  const health = view.kind === "health" ? view.health : null;
  const label =
    view.kind === "checking"
      ? "Checking"
      : health?.status === "ok"
        ? "Connected"
        : health
          ? "Unavailable"
          : "Unreachable";
  const tone =
    label === "Connected"
      ? "text-emerald-700"
      : label === "Checking"
        ? "text-slate-500"
        : "text-red-700";

  return (
    <main className="min-h-screen grid place-items-center p-6">
      <section className="w-full max-w-lg rounded-2xl bg-white p-8 shadow-sm">
        <p className="text-xs font-semibold tracking-widest text-slate-500 uppercase">
          Winter logistics · System check
        </p>
        <h1 className="mt-3 text-4xl font-bold tracking-tight">FrostRoute</h1>
        <div className="mt-8 flex flex-wrap justify-between gap-3 border-y border-slate-200 py-5">
          <span>
            {apiBase ? "Configured API" : "Local API"} <code>/health</code>
          </span>
          <strong role="status" className={tone}>
            {label}
          </strong>
        </div>
        <dl className="mt-5 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
          {health?.status === "ok" && (
            <>
              <dt className="text-slate-500">Version</dt>
              <dd data-testid="version">{health.version}</dd>
              <dt className="text-slate-500">Seeded</dt>
              <dd>{new Date(health.seededAt).toLocaleString()}</dd>
            </>
          )}
          {health?.status === "unavailable" && (
            <>
              <dt className="text-slate-500">Reason</dt>
              <dd data-testid="reason">
                {reasonText[health.reason] ?? health.reason}
              </dd>
            </>
          )}
          {health && (
            <>
              <dt className="text-slate-500">Storage</dt>
              <dd>{health.storage}</dd>
              <dt className="text-slate-500">Request ID</dt>
              <dd>
                <code className="break-all" data-testid="request-id">
                  {health.requestId}
                </code>
              </dd>
            </>
          )}
          {view.kind === "unreachable" && (
            <>
              <dt className="text-slate-500">Detail</dt>
              <dd>{view.detail}</dd>
            </>
          )}
        </dl>
        <button
          className="mt-6 rounded-lg bg-slate-900 px-4 py-2 text-sm text-white cursor-pointer disabled:opacity-50"
          disabled={view.kind === "checking"}
          onClick={() => {
            setView({ kind: "checking" });
            retry((n) => n + 1);
          }}
        >
          Check again
        </button>
      </section>
    </main>
  );
}
