import { useState, useEffect } from "react";
import { HealthSchema } from "../../../packages/contracts/src/index";

const base = (import.meta.env.VITE_API_URL ?? "").replace(/\/$/, "");
const url = base + "/health";

export default function App() {
  const [status, setStatus] = useState<
    "Checking" | "Connected" | "Unavailable"
  >("Checking");
  const [attempt, retry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    let active = true;
    fetch(url, { signal: controller.signal, cache: "no-store" })
      .then(async (r) => {
        if (!r.ok) throw Error("HTTP error");
        HealthSchema.parse(await r.json());
        if (active) setStatus("Connected");
      })
      .catch(() => {
        if (active) setStatus("Unavailable");
      })
      .finally(() => clearTimeout(timer));
    return () => {
      active = false;
      clearTimeout(timer);
      controller.abort();
    };
  }, [attempt]);
  return (
    <main className="min-h-screen grid place-items-center p-6">
      <section className="w-full max-w-lg rounded-2xl bg-white p-8 shadow-sm">
        <p className="text-xs font-semibold tracking-widest text-slate-500 uppercase">
          Winter logistics · System check
        </p>
        <h1 className="mt-3 text-4xl font-bold tracking-tight">FrostRoute</h1>
        <div className="mt-8 flex flex-wrap justify-between gap-3 border-y border-slate-200 py-5">
          <span>
            {base ? "Configured API" : "Local API"} <code>/health</code>
          </span>
          <strong
            role="status"
            className={
              status === "Connected"
                ? "text-emerald-700"
                : status === "Unavailable"
                  ? "text-red-700"
                  : "text-slate-500"
            }
          >
            {status}
          </strong>
        </div>
        <button
          className="mt-6 rounded-lg bg-slate-900 px-4 py-2 text-sm text-white cursor-pointer disabled:opacity-50"
          disabled={status === "Checking"}
          onClick={() => {
            setStatus("Checking");
            retry((n) => n + 1);
          }}
        >
          Check again
        </button>
      </section>
    </main>
  );
}
