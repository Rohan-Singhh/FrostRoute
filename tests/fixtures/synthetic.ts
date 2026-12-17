import {
  FixtureSchema,
  type NetworkSnapshot,
} from "../../packages/contracts/src/index";
import { validateNetwork } from "../../packages/engine/src/index";
import network from "./synthetic/network.json";
import roads from "./synthetic/roads.json";
import fog from "./synthetic/fog.json";

/**
 * A small hand-made network for engine tests. Its travel times are fixed round
 * numbers, so expected minutes can be worked out by hand, and it never changes
 * when the demo corridor's captured road data does.
 */
const fixture = FixtureSchema.parse({
  ...network,
  snapshot: {
    ...network.snapshot,
    roads,
    fogZones: fog.zones,
    disruptions: [],
  },
});
const violations = validateNetwork(fixture.snapshot);
if (violations.length) {
  throw new Error(violations.map((v) => v.message).join("; "));
}

export const synthetic = (): NetworkSnapshot =>
  structuredClone(fixture.snapshot);
