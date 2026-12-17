# FrostRoute

Winter freight recovery, built in TypeScript. Each visitor starts an isolated **demo run**: a private copy of a fictional distributor's network on the Delhi–Lucknow winter fog corridor (warehouses, trucks, stock, orders and shipments on OSM-based roads) stored in DynamoDB and opened with a per-run token. A server-owned simulation clock moves the trucks along their roads on a map, and every change is recorded in the run's event log. Simulated fog slows or closes roads, and the run shows which orders it delays or threatens. For an order at risk it lists the ways to recover (wait it out, take a detour, or store the load at a warehouse and supply the customer from another warehouse's stock) with each one's arrival, lateness and itemised extra cost, using real published rates where a source was found and labelling every assumption and unknown (see [assumptions](docs/assumptions.md#recovery-costs)). The dispatcher can approve one plan: the server checks it again, saves it in one transaction with a receipt, and refuses it with fresh plans if the run has moved on (for example when another order has taken the stock it needed).

## Run locally

Use Node.js 24 and npm. From the repository root:

```sh
npm ci
npm run check
npm run dev
```

Open the address Vite prints and choose **Start a run**, then **Play**. The chip reads **API connected · memory · local** when the local API answered. No AWS access is needed locally: the dev server runs the same API code against in-memory storage, so local runs disappear when the dev server restarts.

## Commands

| Command                  | What it does                                                                                                                                                                                                                                                                                                                                 |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run check`          | Type checking, lint, unit tests and both builds. CI runs this on every push.                                                                                                                                                                                                                                                                 |
| `npm run dev`            | Local site and API on http://localhost:5173                                                                                                                                                                                                                                                                                                  |
| `npm run build`          | Lambda bundle to `apps/api/dist/lambda/` and site to `apps/web/dist/`                                                                                                                                                                                                                                                                        |
| `npm run deploy`         | Builds the Lambda and deploys the AWS stack (asks before changing anything)                                                                                                                                                                                                                                                                  |
| `npm run seed`           | Writes the version record `/health` reads. `node scripts/seed.ts --remove` deletes it.                                                                                                                                                                                                                                                       |
| `npm run smoke`          | Checks the deployed API: health, deployed commit, CORS, and creating, opening and playing a run, adding fog, ranking plans, and approving one (a stale approval refused, two simultaneous approvals with exactly one saved, an identical retry returning the original receipt). `node scripts/smoke.ts --expect unavailable` before seeding. |
| `npm run infra:validate` | Lints `infra/template.yaml` with SAM                                                                                                                                                                                                                                                                                                         |
| `npm run format`         | Formats source, tests and scripts                                                                                                                                                                                                                                                                                                            |
| `npm run roads`          | Rebuilds the road data (roads, fog belts, named road stretches) from the stored OSRM capture. `node scripts/capture-roads.ts --fetch` captures it again (needs network access to the OSRM server).                                                                                                                                           |
| `npm run benchmark`      | Seeded fog scenarios on a larger simulated network through three policies: cost, orders on time and unfulfilled, extra km, violations, p95 decision time. `npm run benchmark -- --runs 100 --seed 17` (PowerShell 5.1: `node scripts/benchmark.ts --runs 100 --seed 17`). [Results](docs/results.md)                                         |

## Deploy to AWS

Needs the AWS CLI v2, the SAM CLI and a signed-in session (`aws login`). The stack lives in your default region (`aws configure get region`).

Commands that take flags are run with `node scripts/<name>.ts --flag value`. Windows PowerShell 5.1 drops the `--` in `npm run deploy -- --flag`, so the scripts reject unexpected arguments rather than silently ignoring them.

1. **Deploy the API and table.** The script prints the account, region and stack, then SAM shows the change set and waits for `y`.
   ```sh
   node scripts/deploy.ts --alert-email you@example.com
   ```
   Copy the printed **API URL**. The cost alert emails you once usage passes US$2.50 of the US$5 monthly budget.
2. **Check the explicit unavailable state**, then seed and check again:
   ```sh
   node scripts/smoke.ts --expect unavailable
   npm run seed
   npm run smoke
   ```
3. **Host the site.** Put the API URL from step 1 in `apps/web/.env.production` and push. In the Amplify console choose _Deploy from Git → GitHub_, pick this repository and `main`, and set the build in the console: install `npm ci`, build `npm run build`, output directory `apps/web/dist`. The repository has no `amplify.yml`; the console settings are the source of truth.
4. **Allow the hosted origin in CORS** using the Amplify domain, e.g. `https://frostroute.amplify.app`:
   ```sh
   node scripts/deploy.ts --web-origin https://frostroute.amplify.app
   npm run smoke
   ```
   Later deploys reuse the saved origin and email, so plain `npm run deploy` is enough. Each deploy stamps the Lambda with the commit it was built from (`git-<sha>`, plus `-dirty` for uncommitted changes); `/health` reports it as `build`, and smoke fails if it is not your local `HEAD`.
5. **Trace a request.** Every response carries an `x-request-id` header, and every Lambda log line for that request carries the same `requestId`:
   ```sh
   aws logs tail <LogGroupName from deploy> --since 15m
   ```

### Teardown

```sh
sam delete --stack-name frostroute-dev
```

Then delete the Amplify app in the console. The table and logs are removed with the stack.

## Configuration

`VITE_API_URL` is the API the site calls. Production builds read it from `apps/web/.env.production`, which holds the deployed API URL; it is public, not a secret, and keeping it in the repository makes every build reach the API regardless of hosting settings. A `VITE_API_URL` set in the build environment overrides it. `npm run dev` ignores that file and uses the local API; to call AWS while developing, set `VITE_API_URL` in `apps/web/.env.local` (CORS allows `http://localhost:5173`). Never put credentials in `VITE_` variables: they are bundled into public JavaScript.

## Demo runs

- `POST /runs` with `{ "fixture": "winter-corridor" }` returns `201` with a `token` and the run. The token is shown once; the browser keeps it in `localStorage`, so a refresh reopens the same run and another browser gets its own.
- `GET /runs/{id}` needs the token in the `x-run-token` header: missing is `401`, wrong is `403`, unknown or expired is `404`.
- `POST /runs/{id}/clock` controls the simulation clock with `{ "action": "play" | "pause" | "reset", "expectedVersion": n }` or `{ "action": "speed", "speed": 1 | 5 | 10 | 30 | 60, "expectedVersion": n }`. `expectedVersion` is the `stateVersion` the browser last saw; if the run has changed since, the answer is `409 conflict` and nothing is applied. A command that changes nothing (pausing a paused clock) returns `200` without a write. A run accepts at most 400 events (`429` after that); reset starts the day again.
- `POST /runs/{id}/events` adds simulated fog: `{ "eventId": uuid, "kind": "fog", "zoneId": "FOG-YEW", "startMinute": n, "endMinute": n, "effect": { "type": "slowdown", "speedPercent": 10-90 } | { "type": "closure" }, "expectedVersion": n }`. The client chooses `eventId`, so a retried request is applied once: the same ID with the same content returns `200` unchanged, with different content `409`. Fog never starts before the current minute. A run holds at most 20 fog events; reset clears them.
- `POST /runs/{id}/plans` with `{ "expectedVersion": n }` (optionally `"penalties": [{ "orderId": "ORD-1", "paisePerHour": 0-10000000 }]` for a what-if comparison) works out every recovery plan for every order at risk (waiting, detours, warehouse substitution, a passing truck's pickup at a hub, and splitting a divisible order across two warehouses) from the run settled on a copy to the current minute, ranks them and returns `201` with the proposal: `planId`, the `stateVersion` and `minute` it came from, `expiresAt` (15 minutes), the `requestId`, and per order the ranked comparison, the waiting baseline and savings against it (definitive only when no cost is unknown), each plan's changed stops and end-of-day stock preview, and a dispatch review when every plan fails. The run is not changed and its version does not move. The proposal is stored as a `PLAN#` item so a later approval can name it. A stale `expectedVersion` is `409`; an unknown order in `penalties` is `400`. The rates come from `data/rates.json` and `data/scenarios/warehouse.json`.
- `POST /runs/{id}/plans/{planId}/approve` with `{ "idempotencyKey": uuid, "optionId": "...", "expectedVersion": n }` (and `"acceptedApprovals": ["ORD-2"]` when a plan makes another order with a soft deadline late) approves one plan of a stored proposal. The server checks the proposal has not expired or been approved, checks the plan again at the current minute, and saves its changes, the new version, a receipt and an audit event in one conditioned DynamoDB transaction. Stock is only reserved then; it moves when a truck departs or arrives. `200` returns `{ receipt, replayed, run }`; an identical retry returns the original receipt with `replayed: true`, and the same key with a different request is `409 key-reused`. A refusal writes nothing to the run: `409` (`conflict` for a stale version, a lost race or a plan set already used; `plan-rejected` when the plan no longer holds; `needs-approval`) or `410 plan-expired`, each with `reasons`, the run as saved and a `fresh` proposal. What-if proposals cannot be approved (`400`).
- `POST /runs/{id}/events` with `{ "eventId": uuid, "kind": "competing-order", "warehouseId": "WH-D", "skuId": "SKU-BLANKET", "units": n, "expectedVersion": n }` simulates another customer's order (outside this network) reserving units at a warehouse, for the conflict demo. Applied once per event ID; never more than the units on the shelf.
- Runs expire after 24 hours. The API creates at most 200 runs per UTC day (`429 run-limit` after that) to keep a public demo inside its budget.
- The company, stock, trucks and orders are invented and labelled so in the page; roads and distances are OSM-based (© OpenStreetMap contributors, routed by OSRM) and truck times are estimates (see [assumptions](docs/assumptions.md)). Fixtures live in `data/` and are chosen from an allowlist; the request never names a file path.

See [architecture](docs/ARCHITECTURE.md) and [assumptions](docs/assumptions.md).
