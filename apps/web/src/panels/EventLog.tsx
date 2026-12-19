import type {
  NetworkSnapshot,
  RunView,
} from "../../../../packages/contracts/src/index";
import {
  effectStart,
  type MovementEvent,
} from "../../../../packages/engine/src/index";
import { clockAt } from "../format";
import { eventLabel } from "../events";

interface Line {
  key: string;
  minute: number;
  text: string;
  simulated?: boolean;
}

/**
 * The run's history, newest first: stored events plus movements that have
 * happened on the clock since the last command and are saved with the next one.
 */
export function EventLog({
  run,
  live,
  pending,
}: {
  run: RunView;
  live: NetworkSnapshot;
  pending: MovementEvent[];
}) {
  const name = new Map(live.locations.map((l) => [l.id, l.name]));
  const truck = new Map(live.vehicles.map((v) => [v.id, v.name]));
  const shipment = new Map(live.shipments.map((x) => [x.id, x]));
  const movement = (e: {
    kind: string;
    shipmentId?: string;
    vehicleId?: string;
    locationId?: string;
  }) => {
    const x = shipment.get(e.shipmentId ?? "");
    const load = x ? `${x.quantity} cartons` : (e.shipmentId ?? "its load");
    const where = name.get(e.locationId ?? "") ?? e.locationId;
    const who = truck.get(e.vehicleId ?? "") ?? e.vehicleId;
    return e.kind === "departed"
      ? `${who} left ${where} with ${load}${x ? ` for ${name.get(x.destinationId) ?? x.destinationId}` : ""}`
      : `${who} reached ${where} with ${load}`;
  };

  const at = (m: number) => clockAt(m, run.clockStartLabel);
  const REPORTED: Record<string, string> = {
    fog: "Fog reported",
    accident: "Pile-up reported",
    "speed-limit": "Speed limit in force",
    breakdown: "Breakdown reported",
  };
  // Worded as it stood when it was reported: fog still ahead "closes the
  // road at", fog already on is "closed until".
  const hhmm = (m: number) => at(m).replace(/ .*$/, "");
  const fog = (kind: string, minute: number, id?: string) => {
    const d = live.disruptions.find((x) => x.id === id);
    return d
      ? `${REPORTED[kind] ?? "Event reported"}. ${eventLabel(live, d, minute, hhmm).line}`
      : `${REPORTED[kind] ?? "Event reported"} (cleared by a later reset)`;
  };

  const approved = (receiptId?: string) => {
    const r = run.receipts.find((x) => x.receiptId === receiptId);
    return r ? `Plan approved: ${r.title}` : "Plan approved";
  };
  const competing = (e: { units?: number; locationId?: string }) =>
    `Another customer's order (outside this network) set aside ${e.units ?? "some"} cartons at ${name.get(e.locationId ?? "") ?? e.locationId}`;

  // A breakdown is reported when it happens, not when the demo set it up:
  // left out until then (`live` holds only what is known), and also once a
  // reset has cleared it.
  const breakdownAt = (id?: string) => {
    const d = live.disruptions.find((x) => x.id === id);
    return d ? effectStart(live, d) : null;
  };
  const shown = run.events.filter(
    (e) => e.kind !== "breakdown" || breakdownAt(e.disruptionId) !== null,
  );

  const lines: Line[] = [
    ...shown.map((e) => ({
      key: `${e.kind === "reset" ? "r" : "s"}${e.seq}`,
      minute: e.minute,
      simulated:
        e.kind === "fog" ||
        e.kind === "accident" ||
        e.kind === "speed-limit" ||
        e.kind === "breakdown" ||
        e.kind === "competing-order",
      text:
        e.kind === "departed" || e.kind === "arrived"
          ? movement(e)
          : e.kind === "fog" ||
              e.kind === "accident" ||
              e.kind === "speed-limit" ||
              e.kind === "breakdown"
            ? fog(e.kind, e.minute, e.disruptionId)
            : e.kind === "approved"
              ? approved(e.receiptId)
              : e.kind === "competing-order"
                ? competing(e)
                : e.kind === "speed"
                  ? `Speed set to ${e.speed} min/s`
                  : e.kind === "reset"
                    ? "Run reset to the starting state"
                    : e.kind === "play"
                      ? "Clock started"
                      : "Clock paused",
    })),
    ...pending.map((e, i) => ({
      key: `p${i}`,
      minute: e.minute,
      text: movement(e),
    })),
  ];
  // Each breakdown moves to the minute it happened, after what came before
  // it (and never back past a reset).
  for (const e of shown) {
    if (e.kind !== "breakdown") continue;
    const from = lines.findIndex((l) => l.key === `s${e.seq}`);
    const [line] = lines.splice(from, 1);
    const when = Math.max(line!.minute, breakdownAt(e.disruptionId)!);
    let to = from;
    while (
      to < lines.length &&
      lines[to]!.minute <= when &&
      !lines[to]!.key.startsWith("r")
    ) {
      to++;
    }
    lines.splice(to, 0, {
      ...line!,
      minute: when,
      text: fog(e.kind, when, e.disruptionId),
    });
  }
  lines.reverse();

  return (
    <section className="rounded-2xl bg-white p-5 shadow-sm">
      <h2 className="text-lg font-semibold">Event log</h2>
      {lines.length === 0 ? (
        <p className="mt-2 text-sm text-slate-500">
          Nothing yet. Press Play to start the clock.
        </p>
      ) : (
        <ol
          className="mt-3 max-h-56 space-y-1 overflow-y-auto text-sm"
          data-testid="events"
        >
          {lines.map((l) => (
            <li key={l.key} className="flex gap-3">
              <span className="w-24 shrink-0 text-slate-500 tabular-nums">
                {clockAt(Math.floor(l.minute), run.clockStartLabel)}
              </span>
              <span>
                {l.simulated && (
                  <span className="mr-1 rounded bg-amber-100 px-1.5 py-0.5 text-xs font-medium text-amber-800">
                    Simulated
                  </span>
                )}
                {l.text}
              </span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
