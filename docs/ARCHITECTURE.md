# Architecture

```
Browser (Amplify Hosting)
   │  GET /health, POST /runs, GET /runs/{id}, POST /runs/{id}/clock, POST /runs/{id}/events,
   │  POST /runs/{id}/plans, POST /runs/{id}/plans/{planId}/approve
   │  CORS: hosted origin + localhost:5173
   ▼
API Gateway HTTP API        throttled: 10 req/s, burst 20
   │
   ▼
Lambda (Node.js 24, arm64)  apps/api/src/handler.ts → app.ts → routes/*
   │  RunRepo interface
   ▼
DynamoDB (on demand)        PK/SK keys, TTL on expiresAt, IAM scoped to the one table
```

## Layout

- `packages/contracts` — Zod schemas shared by the browser, the API, tests and scripts. Every response is validated against them.
- `apps/api/src/app.ts` — transport-neutral router. Takes `{ method, path, headers, body, requestId }`, returns status, headers and JSON. Logs one line per request with status and duration.
- `apps/api/src/routes/runs.ts` — create and open demo runs (token issue and check, expiry, the daily run limit), apply clock commands and add fog events.
- `apps/api/src/routes/plans.ts` — `POST /runs/{id}/plans`: checks the token and the version, settles the run to the current whole minute on a copy (never saved), ranks every plan for every order at risk with `planSet`, and stores the proposal as a `PLAN#` item, conditioned on the run still being at that version. `fixtures.ts` also holds each fixture's recovery context (rate card, road stretches, warehouse operations).
- `apps/api/src/routes/approve.ts` — `POST /runs/{id}/plans/{planId}/approve`: replays an identical retry from its receipt, loads the stored proposal, checks expiry, the approval mark, the version and what-if penalties, settles the run to the current minute, re-checks the plan there (`recheckPlan`), applies it (`applyPlan`) and saves everything with `repo.commitPlan`. A refusal writes nothing to the run and returns the reasons, the run and a fresh proposal (`proposePlans` in `plans.ts`).
- `apps/api/src/storage/commitPlan.ts` — the approval as one `TransactWriteItems`: `META` (version check), `PLAN#` (exists, never approved), `RECEIPT#` (key never used), then each changed stock row, shipment and vehicle conditioned on its values as read, new items on not existing, and the events. Maps a used key to `ReceiptExistsError` and any other failed condition or concurrent transaction to `ConflictError`.
- `apps/api/src/routes/runs.ts` also takes `kind: "competing-order"` on `POST /runs/{id}/events`: a simulated order outside the network that reserves units at a warehouse (the conflict demo).
- `apps/api/src/fixtures.ts` — the fixture allowlist. Every fixture is schema-checked and passes `validateNetwork` before a run is created from it.
- `apps/api/src/handler.ts` — Lambda adapter. Builds the DynamoDB client once per container and uses the Lambda request ID, so the ID shown in the browser matches the log lines.
- `apps/api/src/storage/runRepo.ts` — the storage boundary. `DynamoRunRepo` for AWS, `MemoryRunRepo` for local development and tests. Routes never import the AWS SDK. `runItems.ts` maps a run to and from its DynamoDB items.
- `apps/web/vite.config.ts` — runs the same `app.ts` with `MemoryRunRepo` inside the dev and preview servers, so local development needs no AWS access.
- `apps/web/src/live.ts` — turns the last saved run into the state shown now, using the same engine code as the API. `map/RunMap.tsx` draws it with MapLibre; it is loaded lazily, so the tables and controls never wait for the map.
- `packages/engine` — deterministic logic with no I/O. It receives a snapshot and explicit time, never calls AWS or reads the clock.
  - `state.ts` — `validateNetwork` (references, storage classes, capacities, reservations, road geometry, routes) and the inventory ledger.
  - `movement.ts` — route timelines and truck positions along road polylines.
  - `simulate.ts` — `advanceTo(snapshot, minute)`: applies departures and arrivals due by that minute.
  - `clock.ts` — the simulation minute a clock shows at a given real time.
  - `disruption.ts` — which roads a fog zone covers, and each order's original and revised arrival.
  - `recovery/` — costed recovery options. `trip.ts` finds where a plan can start (the next node, or where the truck holds) and the undisrupted rest of the trip every plan is measured against. `strategies/wait.ts` and `strategies/detour.ts` build road plans (detours by bounded simple-path search). `cost.ts` prices a plan's quantities into itemised lines from a rate card (tolls by named stretch, late penalties from each order), and compares options. `feasibility.ts` gives the readable reasons a plan is ruled out (closed road, past the day's end, short of stock). `options.ts` ties them together: `recoveryFor(snapshot, minute, { rates, stretches, ops })` returns one comparison per order at risk. Later strategies build an `OptionDraft` and call `priceDraft`.
    - `strategies/substitute.ts` — warehouse substitution: store the load at a reachable warehouse, supply the order from another warehouse's free stock on its own free truck. Offered only when `ops` (warehouse operations) is in the context. `trip.ts` also has `fastestRoutes` (Dijkstra by undisrupted minutes, never through a customer) for it.
    - `feasibility.ts` — `rejectionsFor(snapshot, plan, ops)` re-derives every reason from a plan's changes (closed roads, stock, the store's space, storage class and receiving hours, the supplier's permission, SKU and free truck, dispatch hours, the day's end), so the same call tells whether an earlier plan still holds.
    - `strategies/pickup.ts` — passing-truck pickup: the delayed load goes to a hub, where a truck already passing it takes the load on, delivers it to the customer first and then carries on. `strategies/split.ts` — split fulfilment: two warehouses each send part of a divisible order when no single warehouse can send it all.
    - `rank.ts` — `compareOptions` and `rankOrder`: hard violations last, then fewest priority orders left undelivered today, known cost, total and worst lateness, no approval needed, the simpler plan and the plan ID. A comparison also lists the kinds of plan that do not apply (`notOffered`), with the reason. `baselineSavings` measures each plan against waiting (definitive only with no unknown cost); `dispatchReview` lists the constraints when every plan fails.
    - `proposal.ts` — `planSet(snapshot, minute, ctx, penalties)`: every order at risk, its plans (at most `MAX_PLANS_PER_ORDER`), the waiting baseline and savings, each plan's changed stops (`planStops`), stock previews for the possible plans and the review when none is possible. `withPenalties` applies what-if late penalties on a copy.
    - `feasibility.ts` also checks handovers (authorised hub, the load going there, the passing truck's trip stopping there, capacity with both loads aboard), that every order a plan touches still arrives in full and in one delivery unless divisible, and that no other order with a hard deadline is made late; `deadlineApprovals` lists the soft ones that need explicit approval.
    - `apply.ts` — `applyPlan(snapshot, plan, ops)` returns the snapshot as at approval, or the reasons it cannot be applied; never changes its input. `previewPlan` runs it on a copy and advances both futures to the end of the day: stock now, without and with the plan, and the deliveries it makes. `recheckPlan(snapshot, minute, ctx, proposed)` works the order's plans out again at the approval minute and returns the fresh copy of the proposed plan, or why it no longer holds (`planSignature` compares the physical changes, ignoring times). `stockDiff` lists the stock rows two snapshots disagree on, for the receipt.
- `packages/contracts/src/recovery.ts` — Zod schemas for the rate card, road stretches, cost lines, recovery options (with a substitution's storage and supply details), comparisons, warehouse operations, plan previews, and the plan request and proposal the API serves (`PlanRequestSchema`, `PlanProposalSchema`, `OrderPlansSchema`, `PlanStopSchema`).
- Shipments may carry `receiveAs` (stored), `divertedFromOrderId` and `notBefore` (the truck leaves a route node no earlier than a minute, so a changed route never rewrites travel already done; a `handover` entry also holds it until a set time after both it and another shipment's load have arrived); a shipment without `orderId` is a transfer to a warehouse, or to a hub when another shipment takes it on. A shipment with `handoff` carries units handed over at its origin hub and rides on its carrier's trip: `routeTimeline` takes its timing from the carrier, and the ledger counts those units once, in transit, until it delivers them.
- `data/scenarios/warehouse.json` — warehouse operations for substitution (unloading and loading time per unit, days stored, what happens to the stored units), each figure labelled with its basis. Schema `WarehouseOpsSchema`.
- `data/rates.json` — the corridor's rate card, with sources. `data/road-stretches.json` — each road's named stretches and their lengths, derived from the OSRM capture for toll pricing.
- `apps/web/src/screens/Fix.tsx` — step 4, the fix, beside the same map: "Find fixes" asks the API for a proposal; the possible plans are cards in plain words ("Wait for the road to open", "Send from Kanpur DC instead"), with arrival, extra cost and a "Meets the deadline" or "Lowest cost" badge. Picking a card previews it on the map and lists its steps and cost breakdown; nothing is changed until it is approved. The approve bar stays in view at the bottom, with a checkbox for each soft-deadline lateness the plan needs accepted. The plan set's IDs, the what-if late penalty, the ranking note, "How costs are worked out" and the conflict test sit in the technical fold. `apps/web/src/plans.ts` holds its plain-language text; `panels/PlanCompare.tsx` keeps the plan types, the first plan to show and the what-if control; `panels/RecoveryPanel.tsx` the steps of a substitution, split or pickup and the cost note (`costs.ts` has the rate text).
- The conflict test (technical fold, for a plan that takes free stock) sends a simulated competing order for those units; approving then shows the refusal at the top with the fresh plans and their first plan selected. `apps/web/src/panels/DecisionLog.tsx` — in the technical fold of step 5: each receipt (what was approved, arrivals, stock set aside now and what moves on arrival, the cost, receipt and request IDs, the proposal's request, the version change and the item key), then approvals refused in this browser.
- `apps/web/src/map/layers.ts` `planFeatures` — a previewed plan as its own GeoJSON source: new roads, planned roads it would leave and changed stops. The committed `routes` source is never touched by a preview.
- `data/network.json` — the winter-corridor fixture: a fictional distributor on the Delhi–Lucknow corridor. `data/roads.json` — its OSM-based road network, and `data/scenarios/fog.json` — the fog belts a run can use. Both are generated from `data/osm/capture.json` (see [assumptions](assumptions.md)).
- `scripts/capture-roads.ts` — captures road geometry and distance from OSRM once (`--fetch`) and derives the road files (including `data/road-stretches.json`) from the stored capture. `scripts/lib/roads.ts` holds the corridor definition, the checks and the derivation, so a test can confirm the committed files match the capture.
- `apps/web/src/story.ts` and `places.ts` — the situation line, the plain-language order and truck lists, the details card for a clicked place, a truck's card (its state, what it carries and where, weight and space used against capacity), and `journey`: a trip as timed steps from the engine's timeline. Every number in them comes from the engine and the stock ledger.
- The site is five steps taken in order, kept in the URL hash (`apps/web/src/router.ts`) so a refresh and a shared link land on the same step with no hosting rewrites. The top bar shows where you are; it is not a menu, and each step moves on with one button in a bar at the bottom: `screens/Overview.tsx` (start or continue a run), `screens/Scenario.tsx` (fog on one road or several, each with its own strength (closed, thick, light) and length, or "No fog today"; each fog is its own event, sent one after another, and a retry resends the same event IDs), `screens/Live.tsx` (the delivery at risk with its deadline line, or the all-clear; the map with truck icons whose hover or tap card shows the load, destination and space used; deliveries and trucks), `screens/Fix.tsx` (above; the clock is paused while a fix is chosen, so the plans on screen stay true, and runs again on approval or Back) and `screens/Decisions.tsx`, "Track delivery": the approved plan happening live, with the promised arrival, a progress bar, the map and a step-by-step feed (approval, stock set aside, each truck leaving, stopping for a closed road, slowing in fog, passing towns, delivering) ticked off as the clock passes each time, until the banner turns to "Delivered"; Fast-forward runs the clock at its fastest. An order whose lateness was approved is not "at risk" again unless more fog makes it later than approved (`story.ts` `ordersAtRisk`).. Data sources, run IDs, the event log, extra fog controls and network details are in a "Technical details" fold on each step. `App.tsx` keeps the run, the clock commands, plans and approvals, and sends a step that is not reachable yet (a fix with nothing at risk, a result with nothing approved) back to step 3. `ui.tsx` holds the shared cards, badges, buttons, step bar, bottom bar and deadline line. The fix step opens on the earliest plan that keeps every deadline, when there is one; the ranking itself is unchanged.
- `tests/fixtures/synthetic/` — a small hand-made network with round travel times for engine tests. `tests/fixtures/workedExample.ts` — the owner's worked cost example on it, with test-only rates.
- `infra/template.yaml` — SAM stack: HTTP API, Lambda, table, log group (7-day retention) and an optional monthly cost budget.
- `scripts/` — `deploy`, `seed`, `smoke` and `capture-roads`. They call the AWS CLI, so they use the same `aws login` session and store nothing.

## Health contract

| Status    | Body                                                  | Meaning                                                                     |
| --------- | ----------------------------------------------------- | --------------------------------------------------------------------------- |
| 200       | `status: "ok"`, version, seededAt, storage, requestId | The version record was read                                                 |
| 503       | `status: "unavailable"`, reason                       | `version-record-missing`, `version-record-invalid` or `storage-unreachable` |
| 404 / 405 | `error.code`, requestId                               | Unknown path or wrong method                                                |

## Run data model

One run is one DynamoDB partition, so a run is read with a single strongly consistent `Query` and never mixes with another run.

| PK               | SK                  | Holds                                                                                                                                                                    |
| ---------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `RUN#<id>`       | `META`              | Run metadata, token hash, state version, clock, network and roads                                                                                                        |
| `RUN#<id>`       | `VEHICLE#<id>`      | One truck                                                                                                                                                                |
| `RUN#<id>`       | `STOCK#<wh>#<sku>`  | Available, reserved and stored units of one SKU at one warehouse                                                                                                         |
| `RUN#<id>`       | `ORDER#<id>`        | One customer order                                                                                                                                                       |
| `RUN#<id>`       | `SHIPMENT#<id>`     | One movement of units on a truck, with its route and departure minute                                                                                                    |
| `RUN#<id>`       | `DISRUPTION#<uuid>` | One fog event: zone, roads, time window and effect                                                                                                                       |
| `RUN#<id>`       | `EVENT#<seq>`       | One entry of the run's event log (clock command, departure, arrival)                                                                                                     |
| `RUN#<id>#PLANS` | `PLAN#<uuid>`       | One proposal of ranked plans, its state version and its expiry; `approval` once a plan of it is approved. A partition of its own, so reading a run never reads proposals |
| `RUN#<id>`       | `RECEIPT#<uuid>`    | One approval receipt, keyed by the client's idempotency key                                                                                                              |
| `SYSTEM`         | `RUNS#<yyyy-mm-dd>` | Runs created that UTC day                                                                                                                                                |

- Every item carries `expiresAt` (epoch seconds, 24 h; a `PLAN#` item its own 15-minute expiry, never later than the run's). DynamoDB TTL deletes them eventually; the API also treats an expired run as gone, because TTL can lag by days.
- Creating a run is one `TransactWriteItems`: increment the day counter under its limit, then put every item with `attribute_not_exists(PK)`. Either the whole run exists or none of it does, and the quota is never consumed by a failed create.
- Quantities are integers: money in paise, time in simulation minutes from the fixture's clock start, weight in grams, volume in litres.
- Inventory states are `available`, `reserved` and `stored` at warehouses, plus `inTransit` and `delivered` derived from shipments. Their sum per SKU is the ledger total, which later checkpoints must keep constant.

- Approving a plan is one `TransactWriteItems` (`storage/commitPlan.ts`): `META` conditioned on the version, `PLAN#` updated with its approval mark only if it exists and has none, `RECEIPT#` put only if the key is new, each changed `STOCK#`, `SHIPMENT#` and `VEHICLE#` item conditioned on its values as read (new ones on not existing), and the new `EVENT#` items. Receipts are read with the run and served in its view; `saveRun` never writes them, so later commands and resets keep them.
- `PLAN#` items are written by `savePlan` in a transaction with a `ConditionCheck` on `META`'s state version, so a proposal is only stored for the state it was worked out from. They live in their own partition (`RUN#<id>#PLANS`), so reading a run never reads them: DynamoDB refuses a query filter on a key attribute. `getPlan` reads one by its ID. `tests/integration/dynamoFlow.test.ts` runs the smoke test's flow through `DynamoRunRepo` against an in-memory DynamoDB (`tests/support/fakeDynamo.ts`) that enforces the service's request rules.

## Simulation clock

- The clock is stored as an anchor: `{ anchorMinute, anchorAt, speed, running }`. The current minute is `anchorMinute + seconds since anchorAt × speed`, capped at the end of the day (minute 1440). Speed is simulation minutes per real second. Nothing runs on a timer: an idle run costs nothing.
- `GET /runs/{id}` never writes. It returns the state as last saved (`settledMinute`), the clock and the server's time. The browser runs the same `advanceTo` locally to show the present, correcting its own clock by the server's.
- A clock command settles the run first: it advances the stored state to the current minute, records the departures and arrivals that happened, then applies the command and re-anchors the clock. `advanceTo` is driven by shipment status, so a delivery is applied exactly once however often the state is settled.
- Each command is one `TransactWriteItems`: `META` conditioned on `stateVersion = expectedVersion`, plus only the items that changed and the new events. Two tabs sending commands at once: one wins, the other gets `409` and reloads. A transaction holds at most 100 items, which the fixture stays well under.
- Reset reloads the fixture as of the deployed code and keeps the event log, so the reset itself is on record.
- Pause rests the clock on a whole minute, rounding up, so a paused run shows exactly the minute its state is settled at.

## Fog

- A fog event names a zone; the server stores the roads the zone covers (at least a third of each road's length inside it), the window and the effect. Fog starts no earlier than the current minute, so travel that has happened never changes.
- Travel is recomputed from each shipment's departure under every stored disruption, with the same pure code on the server and in the browser. A road's speed is the lowest factor in force: 1 normally, `speedPercent / 100` in a slowdown, 0 in a closure. Travel progresses piecewise between window edges; arrival is rounded up to a whole minute.
- Closures: a truck never enters a closed road. At a permitted holding point (warehouse, hub or truck-stop junction) it looks ahead, using only closures already announced, and waits there if it would otherwise queue at a closed road's entry where it may not stop. With no permitted point left, it waits at the entry and the page flags that. A truck already on a road when it closes is stranded until it reopens.
- Each order gets an original ETA (no disruptions), a revised ETA, minutes late against its deadline and a status: on time, delayed (later but within the deadline), threatened (will miss it) or late (delivered after it).
- Adding fog is a state change like a clock command: settle to now, add the event, one version-checked transaction. The client picks the event ID and the server stores a SHA-256 of the request, so a retry is applied once and a reused ID with different content is refused.

## Run tokens

- 32 random bytes, base64url, returned once by `POST /runs`. Only its SHA-256 is stored, and it is compared in constant time.
- Sent in the `x-run-token` header, never in the URL, so it stays out of access logs and browser history. Logs carry the run ID, never the token.
- It guards synthetic demo data in one browser's `localStorage`. It is not a user account, and nothing private is stored behind it.

## Decisions

- **The Lambda is bundled by our own esbuild step**, not SAM's builder. SAM's esbuild builder expects a `package.json` per function, and this repository deliberately has one root `package.json`. `npm run deploy` builds first, then `sam deploy` packages `apps/api/dist/lambda`.
- **The AWS SDK is bundled** into the Lambda instead of using the runtime's copy, so the deployed code runs the exact version the tests ran.
- **CORS is enforced by API Gateway**, not the Lambda. API Gateway adds the CORS headers, and only for allowed origins. Because the catch-all `ANY /{proxy+}` route also matches `OPTIONS`, preflight requests do reach the Lambda, which answers `204` on API paths without reading storage; browsers cache the result for 10 minutes (`MaxAge: 600`).
- **The cost budget excludes credits**, so it reports real usage even while free-plan credits cover the bill.
- **The map draws our own data.** Roads, places and trucks come from the run, not from a tile service, so the map stays correct if the base-map tiles fail to load. Only the faded background map is fetched, from OpenStreetMap's tile servers.
- **The deployed build is stamped with its commit**, so `/health` answers "which code is running" directly. The version record answers a different question: which data was seeded.

- **IAM.** The approval transaction uses `PutItem`, `UpdateItem`, `DeleteItem` and `ConditionCheckItem` through `TransactWriteItems`, which DynamoDB authorises per item with those actions, and reads with `Query` and `GetItem`. The Lambda's policy in `infra/template.yaml` already grants all of them, so no change was needed. The idempotency key travels in the JSON body, so CORS needs no new header.

## Benchmark

- `scripts/benchmark.ts` — `npm run benchmark -- --runs 100 --seed 17` (or `node scripts/benchmark.ts --runs 100 --seed 17`; `--out file.json` writes every result). The engine is written for bundlers, so the script bundles `scripts/lib/benchmark.ts` with the same esbuild as the Lambda build into a temporary file, runs it locally and deletes it. It calls nothing over the network and exits non-zero if any scenario fails an invariant.
- `scripts/lib/benchmark.ts` — the benchmark itself, shared with the tests: the fixture builder (the corridor's roads with two junctions turned into depots), the seeded scenario generator (mulberry32, one generator per scenario derived from the seed and its index, so scenario 7 is the same in a run of 10 or 1,000), the three policies (`decide`), the end-of-day execution and scoring with its invariant checks (`execute`), and the summary, comparisons, digest and report. Randomness lives only here; the engine stays deterministic.
- `data/scenarios/benchmark.json` — the larger simulated fixture (5 warehouses, 15 trucks, 30 orders) and the scenario space the generator draws from.
- `tests/scenarios/invariants.test.ts` — the policies on the worked example (hand-checkable rupees, a day where waiting wins, a day with no possible recovery), the fixture's construction, shared trucks, the generator, and a seeded sample run twice with identical non-timing results and no violation.
- `trip.ts` `tripMates` — the other loads on a shipment's trip (same truck, origin, departure, roads and holds). Road plans move them together (`priceRoutePlan`), `rejectionsFor` rules out a plan that would split a truck, and `shipmentOptions` does not offer substitution, pickup or a split for a shared truck. The demo corridor has one load per truck, so its plans are unchanged.
- Results and how to read them: [results](results.md).
