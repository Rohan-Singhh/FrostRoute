import {
  BreakdownOpsSchema,
  FixtureSchema,
  RateCardSchema,
  RoadStretchesSchema,
  WarehouseOpsSchema,
  type Fixture,
} from "../../../packages/contracts/src/index";
import {
  validateNetwork,
  type RecoveryContext,
} from "../../../packages/engine/src/index";
import winterCorridor from "../../../data/network.json";
import winterRoads from "../../../data/roads.json";
import fogScenario from "../../../data/scenarios/fog.json";
import corridorRates from "../../../data/rates.json";
import corridorStretches from "../../../data/road-stretches.json";
import warehouseOps from "../../../data/scenarios/warehouse.json";
import breakdownOps from "../../../data/scenarios/breakdown.json";

/**
 * Runs can only be created from these. Users never upload network data.
 * Road geometry and fog zones live in their own files so fixtures can share
 * them. Every run starts with no disruptions.
 */
const FIXTURES: Record<string, unknown> = {
  "winter-corridor": {
    ...winterCorridor,
    snapshot: {
      ...winterCorridor.snapshot,
      roads: winterRoads,
      fogZones: fogScenario.zones,
      disruptions: [],
    },
  },
};

export const FIXTURE_IDS = Object.keys(FIXTURES);

export class InvalidFixtureError extends Error {
  constructor(id: string, detail: string) {
    super(`Fixture ${id} is invalid: ${detail}`);
    this.name = "InvalidFixtureError";
  }
}

/** Returns null for an unknown ID; throws if a bundled fixture breaks a rule. */
export function loadFixture(id: string): Fixture | null {
  if (!Object.hasOwn(FIXTURES, id)) return null;
  const parsed = FixtureSchema.safeParse(FIXTURES[id]);
  if (!parsed.success) throw new InvalidFixtureError(id, parsed.error.message);
  const violations = validateNetwork(parsed.data.snapshot);
  if (violations.length) {
    throw new InvalidFixtureError(
      id,
      violations.map((v) => v.message).join("; "),
    );
  }
  return parsed.data;
}

/**
 * The rate card, road stretches and warehouse operations recovery plans are
 * priced with, per fixture: the same files the page uses. Null for a fixture
 * with none. Parsed on first use, so a broken file fails loudly.
 */
const CONTEXTS: Record<string, () => RecoveryContext> = {
  "winter-corridor": () => ({
    rates: RateCardSchema.parse(corridorRates),
    stretches: RoadStretchesSchema.parse(corridorStretches),
    ops: WarehouseOpsSchema.parse(warehouseOps),
    breakdowns: BreakdownOpsSchema.parse(breakdownOps),
  }),
};
const parsedContexts = new Map<string, RecoveryContext>();

export function recoveryContextFor(id: string): RecoveryContext | null {
  if (!Object.hasOwn(CONTEXTS, id)) return null;
  if (!parsedContexts.has(id)) parsedContexts.set(id, CONTEXTS[id]!());
  return parsedContexts.get(id)!;
}
