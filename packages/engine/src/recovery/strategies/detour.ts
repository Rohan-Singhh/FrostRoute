import type { NetworkSnapshot } from "../../../../contracts/src/index";
import { closedRoads } from "../feasibility";
import { legFrom, nodeName, type RoutePlan, type TripStart } from "../trip";

/**
 * Detour: a different road route from where the plan starts to the
 * destination. The road graph is small, so every simple path (no place twice)
 * is enumerated, within two documented bounds. A detour never uses a road
 * closed at any time from the start: only waiting may sit out a closure.
 * Slowed roads are allowed and timed at their reduced speed.
 */

/** Longest route considered, in roads. */
export const MAX_DETOUR_ROADS = 12;
/** Most routes enumerated per shipment; the search stops there. */
export const MAX_ROUTES = 200;

/**
 * Simple paths between two nodes, in a deterministic order (roads by ID),
 * avoiding the given roads and never passing through another customer's site.
 */
export function simplePaths(
  s: NetworkSnapshot,
  from: string,
  to: string,
  avoid: ReadonlySet<string>,
): { routes: string[][]; truncated: boolean } {
  const customers = new Set(
    s.locations.filter((l) => l.kind === "customer").map((l) => l.id),
  );
  const next = new Map<string, { edge: string; node: string }[]>();
  const edges = [...s.roads.edges].sort((a, b) => a.id.localeCompare(b.id));
  for (const e of edges) {
    if (avoid.has(e.id)) continue;
    next.set(e.from, [...(next.get(e.from) ?? []), { edge: e.id, node: e.to }]);
    next.set(e.to, [...(next.get(e.to) ?? []), { edge: e.id, node: e.from }]);
  }
  const routes: string[][] = [];
  let truncated = false;
  const visited = new Set([from]);
  const path: string[] = [];
  const walk = (node: string) => {
    if (truncated) return;
    if (node === to) {
      if (routes.length >= MAX_ROUTES) truncated = true;
      else routes.push([...path]);
      return;
    }
    if (path.length >= MAX_DETOUR_ROADS) return;
    for (const step of next.get(node) ?? []) {
      if (visited.has(step.node)) continue;
      if (customers.has(step.node) && step.node !== to) continue;
      visited.add(step.node);
      path.push(step.edge);
      walk(step.node);
      path.pop();
      visited.delete(step.node);
    }
  };
  walk(from);
  return { routes, truncated };
}

/** "A", "A and B", "A, B and C". */
const listed = (names: string[]) =>
  names.length > 1
    ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`
    : (names[0] ?? "");

/** Every detour from the plan's start, before pricing. */
export function detourPlans(
  s: NetworkSnapshot,
  start: TripStart,
): { plans: RoutePlan[]; truncated: boolean } {
  const x = start.shipment;
  const closed = new Set(closedRoads(s, start.minute).keys());
  const { routes, truncated } = simplePaths(
    s,
    start.nodeId,
    x.destinationId,
    closed,
  );
  const planned = start.remaining.join(",");
  const plannedNodes = new Set([start.nodeId]);
  {
    let at = start.nodeId;
    for (const id of start.remaining) {
      const e = s.roads.edges.find((r) => r.id === id)!;
      at = e.from === at ? e.to : e.from;
      plannedNodes.add(at);
    }
  }
  const plans = routes
    .filter((r) => r.join(",") !== planned)
    .map((route): RoutePlan => {
      const timeline = legFrom(s, x, start.nodeId, start.minute, route);
      const via = timeline.legs
        .map((l) => l.toNode)
        .filter((n) => !plannedNodes.has(n))
        // "Moradabad, NH9" -> "Moradabad": the town is enough in a title.
        .map((n) => nodeName(s, n).split(",")[0]!);
      return {
        id: `detour:${x.id}:${route.join(".")}`,
        strategy: "detour",
        title: via.length
          ? `Detour via ${listed(via)}`
          : `Detour on ${s.roads.edges.find((e) => e.id === timeline.legs.find((l) => !start.remaining.includes(l.edge.id))?.edge.id)?.name ?? "other roads"}`,
        route,
        timeline,
        warnings: [],
      };
    });
  return { plans, truncated };
}
