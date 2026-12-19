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
import corridorRates from "../../../data/rates.json";
import corridorStretches from "../../../data/road-stretches.json";
import warehouseOps from "../../../data/scenarios/warehouse.json";
import breakdownOps from "../../../data/scenarios/breakdown.json";
import { DEFAULT_FIXTURE, FIXTURE_DATA, HANDOVER_FIXTURE } from "./fixtureData";

export { DEFAULT_FIXTURE, HANDOVER_FIXTURE };

/**
 * Runs can only be created from these. Users never upload network data.
 * Road geometry and fog zones live in their own files so fixtures can share
 * them. Every run starts with no disruptions.
 */
const FIXTURES = FIXTURE_DATA;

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
const corridorContext = (): RecoveryContext => ({
  rates: RateCardSchema.parse(corridorRates),
  stretches: RoadStretchesSchema.parse(corridorStretches),
  ops: WarehouseOpsSchema.parse(warehouseOps),
  breakdowns: BreakdownOpsSchema.parse(breakdownOps),
});
const CONTEXTS: Record<string, () => RecoveryContext> = {
  [DEFAULT_FIXTURE]: corridorContext,
  // Same roads, warehouses and rates: only trucks and trips differ.
  [HANDOVER_FIXTURE]: corridorContext,
};
const parsedContexts = new Map<string, RecoveryContext>();

export function recoveryContextFor(id: string): RecoveryContext | null {
  if (!Object.hasOwn(CONTEXTS, id)) return null;
  if (!parsedContexts.has(id)) parsedContexts.set(id, CONTEXTS[id]!());
  return parsedContexts.get(id)!;
}
