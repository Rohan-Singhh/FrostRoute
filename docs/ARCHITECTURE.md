# Architecture

## Checkpoint 1

- apps/web contains the React system check and a Vite development adapter for GET /health.
- apps/api owns the Node.js Lambda handler. It returns the same response locally and when invoked from a bundled build.
- packages/contracts defines the Zod response schema consumed by both runtimes.
- packages/engine reserves the pure TypeScript domain boundary for upcoming simulation work.
- tests/unit verifies the handler and invalid response cases.

## Next checkpoints

1. Deploy the site with Amplify and the API with AWS SAM, API Gateway, Lambda and DynamoDB.
2. Add isolated demo networks, inventory, order records and a replayable map.
3. Evaluate fog disruptions, costed routes, warehouse substitutions and passing-truck pickups with the engine.
4. Validate plans at approval, reserve resources transactionally and benchmark results against baseline policies.

Only the API may access persistent storage. The engine will receive a snapshot and explicit time so tests and replays stay deterministic.
