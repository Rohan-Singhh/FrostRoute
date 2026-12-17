import {
  FixtureSchema,
  type Fixture,
} from "../../../packages/contracts/src/index";
import { validateNetwork } from "../../../packages/engine/src/index";
import winterCorridor from "../../../data/network.json";

/** Runs can only be created from these. Users never upload network data. */
const FIXTURES: Record<string, unknown> = {
  "winter-corridor": winterCorridor,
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
