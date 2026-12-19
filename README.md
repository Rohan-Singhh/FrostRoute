# FrostRoute

Winter freight recovery for North India's fog season, built in TypeScript on AWS. **Live demo: https://frostroute.amplify.app**

A hospital in Lucknow is waiting for 100 cartons of thermal blankets on a truck from Delhi. Overnight the Agra–Lucknow Expressway fogs over, a truck bursts a tyre, or a pile-up closes the road. FrostRoute shows the dispatcher, in five steps, what goes late, every way to fix it with its time and a line-by-line price, and then carries out the chosen plan safely and lets them watch it happen.

1. **Start** a private demo run: a fictional distributor's warehouses, four trucks, stock and orders on the real Delhi–Lucknow corridor (OpenStreetMap roads routed with OSRM), stored in DynamoDB.
2. **What happens on the road today**: fog or a pile-up on one belt of road or several, the fog-season speed limit for trucks (UPEIDA's 50 km/h on the Agra–Lucknow Expressway), a truck breakdown (tyre burst, dead battery, engine failure) at a place ahead on its route, or a clear day. Or load today's **real fog forecast** (Open-Meteo hourly visibility) for each belt.
3. **See the situation**: which delivery goes late and by how much, the deadline line, what dispatchers watch (on time, cartons at risk, trucks moving, recovery spend) and every truck live on the map, with its speed, distance and next stop.
4. **Choose a fix**, beside the same map, with the clock held while you read: wait, take another road, store the load and send the order from another warehouse, hand it to a passing truck, split it, or for a breakdown send a relief truck to take the load (and deliver it, or bring it back while another warehouse supplies the customer). Every rupee shows its sum and the source of its rate.
5. **Track delivery**: approval is checked again on the server and saved in one DynamoDB transaction with a receipt (a stale plan is refused with fresh ones, for example when another order took the stock it needed); then the plan plays out step by step until the order arrives.

What is real and what is not is spelled out in [assumptions](docs/assumptions.md): the roads, diesel price, expressway tolls, driver wages, speed limits and forecast are real or sourced; the national-highway toll is a derived estimate from one plaza's fee; the truck's fuel use (5 km a litre), the company, trucks, stock and orders are assumed or invented; warehouse and breakdown figures are labelled assumptions derived from published rates. One carton is one pack of thermal blankets, 12 kg, 60 L.

**What it achieves, measured.** In a seeded benchmark of 1,000 simulated fog days, the engine's recommended plans delivered 167 more orders on time than doing nothing (24,036 against 23,869 of 30,000) and left 214 fewer undelivered, at 20% more total cost. It delivers more orders on time, and spends more doing it; it is not a general cost saver. Details and limits: [results](docs/results.md).

## Run locally

Use Node.js 24 and npm. From the repository root:

```sh
npm ci
npm run check
npm run dev
```

Open the address Vite prints and choose **Start**. The chip reads **API connected · memory · local** when the local API answered. No AWS access is needed locally: the dev server runs the same API code against in-memory storage, so local runs disappear when the dev server restarts.

## Commands

| Command                  | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run check`          | Type checking, lint, unit tests and both builds. CI runs this on every push.                                                                                                                                                                                                                                                                                                                                                                                              |
| `npm run dev`            | Local site and API on http://localhost:5173                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `npm run build`          | Lambda bundle to `apps/api/dist/lambda/` and site to `apps/web/dist/`                                                                                                                                                                                                                                                                                                                                                                                                     |
| `npm run deploy`         | Builds the Lambda and deploys the AWS stack (asks before changing anything)                                                                                                                                                                                                                                                                                                                                                                                               |
| `npm run seed`           | Writes the version record `/health` reads. `node scripts/seed.ts --remove` deletes it.                                                                                                                                                                                                                                                                                                                                                                                    |
| `npm run smoke`          | Checks the deployed API: health, deployed commit, CORS, and creating, opening and playing a run, adding fog, ranking plans, and approving one (a stale approval refused, two simultaneous approvals with exactly one saved, an identical retry returning the original receipt). `node scripts/smoke.ts --expect unavailable` before seeding.                                                                                                                              |
| `npm run e2e`            | Browser tests of the whole flow on desktop and phone: 16 tests, scenarios S1–S14 (each ready-made day, the decision stop, a refused stale plan, the acceptance tick, continuing without a fix and replay, refresh, the forecast) plus the two recovery flows. CI runs them on every push. Starts a local server; `E2E_URL=https://frostroute.amplify.app npm run e2e` runs them against the hosted site. Install the browser once with `npx playwright install chromium`. |
| `npm run infra:validate` | Lints `infra/template.yaml` with SAM                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `npm run format`         | Formats source, tests and scripts                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `npm run roads`          | Rebuilds the road data (roads, fog belts, named road stretches) from the stored OSRM capture. `node scripts/capture-roads.ts --fetch` captures it again (needs network access to the OSRM server).                                                                                                                                                                                                                                                                        |
| `npm run benchmark`      | Seeded fog scenarios on a larger simulated network through three policies: cost, orders on time and unfulfilled, extra km, violations, p95 decision time. `npm run benchmark -- --runs 100 --seed 17` (PowerShell 5.1: `node scripts/benchmark.ts --runs 100 --seed 17`). [Results](docs/results.md)                                                                                                                                                                      |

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

- `POST /runs` with `{ "fixture": "winter-corridor" }` (or `"winter-corridor-handover"`, the passing-truck day's invented variant) returns `201` with a `token` and the run. The token is shown once; the browser keeps it in `localStorage`, so a refresh reopens the same run and another browser gets its own.
- `GET /runs/{id}` needs the token in the `x-run-token` header: missing is `401`, wrong is `403`, unknown or expired is `404`.
- `POST /runs/{id}/clock` controls the simulation clock with `{ "action": "play", "untilMinute"?: m, "expectedVersion": n }` (stop at minute m), `{ "action": "pause" | "reset", "expectedVersion": n }` or `{ "action": "speed", "speed": 1 | 5 | 10 | 30 | 60, "expectedVersion": n }`. `expectedVersion` is the `stateVersion` the browser last saw; if the run has changed since, the answer is `409 conflict` and nothing is applied. A command that changes nothing (pausing a paused clock) returns `200` without a write. A run accepts at most 400 events (`429` after that); reset starts the day again.
- `POST /runs/{id}/events` also takes a pile-up (`"kind": "accident"`, the same fields as fog, a closure), the fog-season speed limit (`{ "eventId", "kind": "speed-limit", "ruleId": "upeida-agra-lucknow", "expectedVersion" }`) and a breakdown (`{ "eventId", "kind": "breakdown", "vehicleId": "TRK-1", "nodeId": "J-JWR", "cause": "tyre-burst" | "battery" | "engine", "expectedVersion" }`: the truck stops when it reaches that place, still ahead on its trip, for the cause's repair time from `data/scenarios/breakdown.json`). Each is retried safely by its event ID like fog.
- `POST /runs/{id}/events` adds simulated fog: `{ "eventId": uuid, "kind": "fog", "zoneId": "FOG-YEW", "startMinute": n, "endMinute": n, "effect": { "type": "slowdown", "speedPercent": 10-90 } | { "type": "closure" }, "expectedVersion": n }`. The client chooses `eventId`, so a retried request is applied once: the same ID with the same content returns `200` unchanged, with different content `409`. Fog never starts before the current minute. A run holds at most 20 fog events; reset clears them.
- `POST /runs/{id}/plans` with `{ "expectedVersion": n }` (optionally `"penalties": [{ "orderId": "ORD-1", "paisePerHour": 0-10000000 }]` for a what-if comparison) works out every recovery plan for every order at risk (waiting, detours, warehouse substitution, a passing truck's pickup at a hub, and splitting a divisible order across two warehouses) from the run settled on a copy to the current minute, ranks them and returns `201` with the proposal: `planId`, the `stateVersion` and `minute` it came from, `expiresAt` (15 minutes), the `requestId`, and per order the ranked comparison, the waiting baseline and savings against it (definitive only when no cost is unknown), each plan's changed stops and end-of-day stock preview, and a dispatch review when every plan fails. The run is not changed and its version does not move. The proposal is stored as a `PLAN#` item so a later approval can name it. A stale `expectedVersion` is `409`; an unknown order in `penalties` is `400`. The rates come from `data/rates.json` and `data/scenarios/warehouse.json`.
- `POST /runs/{id}/plans/{planId}/approve` with `{ "idempotencyKey": uuid, "optionId": "...", "expectedVersion": n }` (and `"acceptedApprovals": ["ORD-2"]` when a plan makes another order with a soft deadline late) approves one plan of a stored proposal. The server checks the proposal has not expired or been approved, checks the plan again at the current minute, and saves its changes, the new version, a receipt and an audit event in one conditioned DynamoDB transaction. Stock is only reserved then; it moves when a truck departs or arrives. `200` returns `{ receipt, replayed, run }`; an identical retry returns the original receipt with `replayed: true`, and the same key with a different request is `409 key-reused`. A refusal writes nothing to the run: `409` (`conflict` for a stale version, a lost race or a plan set already used; `plan-rejected` when the plan no longer holds; `needs-approval`) or `410 plan-expired`, each with `reasons`, the run as saved and a `fresh` proposal. What-if proposals cannot be approved (`400`).
- `POST /runs/{id}/events` with `{ "eventId": uuid, "kind": "competing-order", "warehouseId": "WH-D", "skuId": "SKU-BLANKET", "units": n, "expectedVersion": n }` simulates another customer's order (outside this network) reserving `units` cartons at a warehouse, for the conflict demo. Applied once per event ID; never more than the cartons on the shelf.
- Runs expire after 24 hours. The API creates at most 200 runs per UTC day (`429 run-limit` after that) to keep a public demo inside its budget.
- The company, stock, trucks and orders are invented and labelled so in the page; roads and distances are OSM-based (© OpenStreetMap contributors, routed by OSRM) and truck times are estimates (see [assumptions](docs/assumptions.md)). Fixtures live in `data/` and are chosen from an allowlist; the request never names a file path.

See [architecture](docs/ARCHITECTURE.md) and [assumptions](docs/assumptions.md).

## Credits

- Road geometry and distances © OpenStreetMap contributors, routed by the OSRM demo server; map tiles © OpenStreetMap contributors.
- Fog forecast: Open-Meteo (open-meteo.com), hourly visibility, fetched by the visitor's browser.
- Rates and rules: the sources listed with each figure in `data/rates.json`, `data/scenarios/breakdown.json` and `data/scenarios/winter-rules.json`, and in [assumptions](docs/assumptions.md).
- Demo storyboard for the submission video: [docs/demo.md](docs/demo.md).
