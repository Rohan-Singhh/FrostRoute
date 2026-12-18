import type { NetworkSnapshot } from "../../../../contracts/src/index";
import { legFrom, nodeName, type RoutePlan, type TripStart } from "../trip";

/**
 * Wait: keep to the planned roads and absorb the delay. Under a closure the
 * truck holds at the last permitted stop before it (the engine's holding
 * rule) until the road reopens; under a slowdown it drives on at reduced
 * speed. This is also what happens if the dispatcher does nothing.
 */
export function waitPlan(s: NetworkSnapshot, start: TripStart): RoutePlan {
  const x = start.shipment;
  const timeline = legFrom(s, x, start.nodeId, start.minute, start.remaining);
  const first = timeline.holds[0];
  const repair = s.disruptions.find(
    (d) => d.kind === "breakdown" && d.id === first?.disruptionId,
  );
  const vehicleName = s.vehicles.find((v) => v.id === x.vehicleId)?.name;
  // After the repair the truck may still meet a closed road and hold again.
  const closedAfter =
    repair &&
    timeline.holds.some(
      (h) =>
        !s.disruptions.some(
          (d) => d.kind === "breakdown" && d.id === h.disruptionId,
        ),
    );
  const title =
    repair && first
      ? closedAfter
        ? `Wait for ${vehicleName ?? x.vehicleId} to be repaired at ${nodeName(s, first.nodeId)} and for the road to reopen, then continue as planned`
        : `Wait for ${vehicleName ?? x.vehicleId} to be repaired at ${nodeName(s, first.nodeId)}, then continue as planned`
      : first
        ? `Wait at ${nodeName(s, first.nodeId)} until the road reopens, then continue as planned`
        : timeline.arriveMinute > start.baselineEta
          ? timeline.disruptionIds.some(
              (id) => s.disruptions.find((d) => d.id === id)?.kind === "fog",
            )
            ? "Keep to the planned route and drive on through the fog"
            : "Keep to the planned route and drive on at the speed limit"
          : "Keep to the planned route";
  const vehicle = s.vehicles.find((v) => v.id === x.vehicleId)?.name;
  return {
    id: `wait:${x.id}`,
    strategy: "wait",
    title,
    route: start.remaining,
    timeline,
    warnings: timeline.holds
      .filter(
        (h) =>
          !h.permitted &&
          !s.disruptions.some(
            (d) => d.kind === "breakdown" && d.id === h.disruptionId,
          ),
      )
      .map(
        (h) =>
          `${vehicle ?? x.vehicleId} would wait at ${nodeName(s, h.nodeId)}, which is not a permitted stop.`,
      ),
  };
}
