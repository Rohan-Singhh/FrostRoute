# Benchmark results

Measured results of `scripts/benchmark.ts`: the same seeded fog scenarios run through three dispatch policies, each scored on what actually happened by the end of the simulated day. **Everything here is simulated**: the network, stock, trucks, orders, deadlines, penalties and fog are invented (see [assumptions](assumptions.md#benchmark)). The roads are the demo corridor's OSM-based roads, and the rates are the corridor's rate card (published figures and labelled assumptions, as in [assumptions](assumptions.md#recovery-costs)). Every cost now has a figure, so every scenario's cost is complete.

## What the benchmark shows

**Network recovery delivers more orders on time, and spends more doing it.** Over 1,000 simulated fog days it delivered 167 more orders on time than waiting (24,036 against 23,869 of 30,000), left 214 fewer undelivered (1,469 against 1,683) and cut total lateness by 10%, but its total cost was 20% higher (Rs 1,50,31,217.12 against Rs 1,25,21,622.57): the extra trucks, warehouse work and restocking that deliver those orders cost money. It is not a general money saver. The narrower cost claim the results support: where network recovery and waiting left the same orders undelivered (872 of the 1,000 days), network recovery was never dearer, and cheaper on 187 of them, mostly through lower late penalties. Every input that is not a published price is an assumption (see [assumptions](assumptions.md#recovery-costs)), so the rupee figures are indicative.

## How these were run

```sh
npm run benchmark -- --runs 100 --seed 17
node scripts/benchmark.ts --runs 100 --seed 17     # the same; use this on Windows PowerShell 5.1, which drops the --
node scripts/benchmark.ts --runs 1000 --seed 17
```

- **Seed** 17. **Sample sizes** 100 scenarios (79 typical, 13 severe, 8 mild) and 1,000 scenarios (799 typical, 97 severe, 104 mild). Each scenario has 30 orders, so 3,000 and 30,000 order outcomes per policy.
- **Code.** Commit `03594933477f7c9e0def9463835997c02f99273e` ("feat: run the day at one hour a second, ...") with the national-highway toll raised from the 2008 base rate (Rs 2.20 a km) to Rs 5.25 a km (one plaza's 2026-27 fee over its length) in `data/rates.json`, uncommitted at the time (the script reports this as "with uncommitted changes"). The dearer toll makes national-highway detours cost more, so these results replace the earlier ones (see [what changed](#what-the-toll-change-did)).
- **Machine.** This development container, Node.js v22.23.5 (the repository asks for Node 24; the benchmark ran on what was installed), with other work running at the same time. Timings will differ elsewhere.
- **Reproducibility.** Every non-timing result is hashed into a digest. Each run was made at least twice and gave the same digest every time: `5fcfab8b681c6044398d5be547494f6b19950503fa0a10fb3f545902fe1c47b8` for 100 scenarios and `ecbead0999ae5a7713537f3e20fb5db7300479ec6437c2611c9ebe0d598eb75b` for 1,000. Only the decision times change between runs. The test `tests/scenarios/invariants.test.ts` also runs a 12-scenario sample twice and requires identical results.
- **Runtime.** 12.8 s for 100 scenarios and 140.1 s for 1,000, for all three policies, the end-of-day simulation and every invariant check.

## The three policies

- **Waiting**: every truck keeps to its planned roads, holding for closures and driving slowly through slowdowns. What happens if nobody acts.
- **Fastest feasible routing**: for each order at risk, the road route (planned roads or any detour) that delivers it soonest without using a closed road, whatever it costs. Trucks only, no stock moves.
- **Network recovery**: the engine's recommended plan for each order at risk, ranked by the same rules the page uses (waiting, detours, warehouse substitution, passing-truck pickup, split).

Each policy starts from the same state, sees the same fog (announced at the decision minute) and has the same permissions. None accepts another order's lateness on a dispatcher's behalf. Details: [assumptions](assumptions.md#benchmark).

## 100 scenarios, seed 17

| Policy                   | Orders on time | Late | Unfulfilled | Hard deadlines missed | Minutes late | Extra km charged | Cost            | Violations | Decision time p50 / p95 |
| ------------------------ | -------------: | ---: | ----------: | --------------------: | -----------: | ---------------: | --------------- | ---------: | ----------------------- |
| Waiting                  |          2,374 |  407 |         219 |                   252 |      213,569 |              0.0 | Rs 14,12,809.57 |          0 | 2.8 ms / 5.4 ms         |
| Fastest feasible routing |          2,375 |  416 |         209 |                   252 |      199,460 |          4,206.4 | Rs 14,06,637.99 |          0 | 3.9 ms / 7.8 ms         |
| Network recovery         |          2,388 |  417 |         195 |                   251 |      194,980 |          7,082.5 | Rs 17,04,228.45 |          0 | 6.0 ms / 14.2 ms        |

Out of 3,000 orders per policy. Network recovery delivered 14 more orders on time than waiting and 24 more within the day, and cost Rs 2,91,418.88 (21%) more in all. The cost column adds up every scenario's cost: where network recovery delivers orders the others leave undelivered, it pays for the trucks and stock that deliver them, while an undelivered order's late penalty is only counted to the day's end. The like-for-like comparisons are below.

Plans followed: waiting 206 waits (92 orders could not arrive today whatever the truck did); fastest routing 39 detours and 170 waits (89 with nothing possible); network recovery 24 detours, 14 warehouse substitutions and 185 waits (75 with nothing possible). With warehouse handling, a vehicle trip and restocking now priced (about Rs 20,000 for 100 cartons), a substitution is chosen only where it pays for itself or delivers an order that would otherwise miss the day.

### Like-for-like cost comparisons

A pair of policies is compared on cost only in scenarios where both left the same orders undelivered. Otherwise the scenario is counted, not priced.

| Comparison                  | Compared | Cheaper | Tied | Dearer | Net cost advantage over compared scenarios | Not compared: different orders undelivered  |
| --------------------------- | -------: | ------: | ---: | -----: | ------------------------------------------ | ------------------------------------------- |
| Network recovery vs waiting |       84 |      15 |   69 |      0 | Rs 50,730.54                               | 16 (network delivered more in all 16)       |
| Network recovery vs fastest |       87 |      15 |   72 |      0 | Rs 52,558.65                               | 13 (network delivered more in all 13)       |
| Fastest routing vs waiting  |       97 |      12 |   72 |     13 | Rs 8,178.91                                | 3 (fastest routing delivered more in all 3) |

Of network recovery's Rs 50,730.54 against waiting, Rs 8,015.65 is lower operating cost (the net of extra distance, tolls avoided on detours, idle hours not spent and the warehouse costs of substitutions) and Rs 42,714.89 is lower late penalties, which are the demo's invented contract terms. These are totals over the compared days only; they do not offset the extra cost of the days where network recovery delivered more.

### Ties and failures

- **Failures: 0.** No scenario broke an invariant under any policy: the stock ledger total of each product was unchanged at the decision minute, every whole hour and the day's end; `validateNetwork` found nothing; no truck entered a closed road; no order that was not at risk ended late or undelivered; every planned order arrived at its forecast minute; and no plan the engine called possible was refused when applied.
- **Ties.** 18 scenarios had nothing at risk, so all three policies did the same. In 48 scenarios network recovery chose to wait for every order at risk. Ties are counted in the table above.
- **Hard deadlines missed** are the fog's doing, not a policy breaking a rule: an order already at risk when the policies decide may still be late. A policy making an order late that was not at risk would be a violation, and there were none.

## 1,000 scenarios, seed 17

| Policy                   | Orders on time |  Late | Unfulfilled | Hard deadlines missed | Minutes late | Extra km charged | Cost              | Violations | Decision time p50 / p95 |
| ------------------------ | -------------: | ----: | ----------: | --------------------: | -----------: | ---------------: | ----------------- | ---------: | ----------------------- |
| Waiting                  |         23,869 | 4,448 |       1,683 |                 2,515 |    1,851,044 |              0.0 | Rs 1,25,21,622.57 |          0 | 2.9 ms / 6.3 ms         |
| Fastest feasible routing |         23,908 | 4,489 |       1,603 |                 2,507 |    1,699,810 |         49,774.0 | Rs 1,25,40,792.06 |          0 | 4.0 ms / 8.9 ms         |
| Network recovery         |         24,036 | 4,495 |       1,469 |                 2,477 |    1,660,192 |         63,295.6 | Rs 1,50,31,217.12 |          0 | 6.3 ms / 14.0 ms        |

Out of 30,000 orders per policy. Network recovery delivered 167 more orders on time than waiting, 214 more within the day and 190,852 fewer minutes late (10%), and cost Rs 25,09,594.55 (20%) more in all. It followed 284 detours, 134 warehouse substitutions and 1,979 waits (545 orders with nothing possible); fastest routing 473 detours and 1,790 waits (679 with nothing possible); waiting 2,241 waits (701 with nothing possible). No pickup or split was followed in these scenarios. Breakdowns, pile-ups and speed limits are not part of the benchmark's scenarios: it measures fog.

| Comparison                  | Compared | Cheaper | Tied | Dearer | Net cost advantage over compared scenarios | Not compared: different orders undelivered    |
| --------------------------- | -------: | ------: | ---: | -----: | ------------------------------------------ | --------------------------------------------- |
| Network recovery vs waiting |      872 |     187 |  685 |      0 | Rs 5,49,131.36                             | 128 (network delivered more in all 128)       |
| Network recovery vs fastest |      892 |     167 |  725 |      0 | Rs 6,68,849.79                             | 108 (network delivered more in all 108)       |
| Fastest routing vs waiting  |      978 |     171 |  666 |    141 | Rs −57,775.10 (net extra cost)             | 22 (fastest routing delivered more in all 22) |

Of network recovery's Rs 5,49,131.36 against waiting, Rs 13,948.99 is lower operating cost and Rs 5,35,182.37 lower late penalties: on the days it can be compared, nearly all of its advantage is lateness avoided under the demo's invented penalties, not money spent less. Fastest routing, which detours whatever it costs, now costs more than waiting over its compared days. Failures: 0. Scenarios with nothing at risk: 144; network recovery waited for every order in 526.

## Cases worth looking at

All from seed 17; any of them can be rerun, because scenario _n_ of a seed is the same whatever the sample size.

- **Waiting wins: scenario 2.** At 06:55 IST slowdowns are announced on the Moradabad–Bareilly belt (to 20% and 30% of normal speed) and the Etawah–Kannauj belt (30%). Eight orders on four trucks are at risk. Waiting costs Rs 14,471.14. Fastest routing sends Truck 5 round by Kanpur and Truck 4 back through Delhi onto the expressways: 400.3 km more and 639 fewer minutes late, but Rs 20,562.99, because the extra kilometres and tolls cost more than the lateness they save. Network recovery waits, so it costs the same as waiting. Waiting beat fastest routing in 13 of the 100 scenarios and 141 of the 1,000.
- **No possible recovery: scenario 6.** A severe day: at 05:25 IST every fog belt closes until the end of the day. Under waiting and fastest routing 17 orders cannot arrive today; no detour avoids every closed road. Network recovery also finds nothing possible for five trucks' orders, but delivers two more orders by warehouse substitution (Kanpur supplies Lucknow, whose road is open, and Agra supplies Jaipur), leaving 15 undelivered. It costs Rs 1,11,044.55 against waiting's Rs 70,209.43, the price of the two trucks, the warehouse work and the restocking that deliver those two orders; because the policies leave different orders undelivered, it is not compared in rupees. Network recovery found no possible plan for some order in 14 of the 100 scenarios and 106 of the 1,000.
- **Network recovery is cheaper: scenario 10.** At 05:10 IST the Jewar–Agra belt closes until 16:00 and the Etawah–Kannauj belt slows. Waiting costs Rs 19,742.22 (Rs 2,013.88 of it driver pay while holding). Network recovery (here the same as fastest routing) sends Truck 1 and Truck 11 by Moradabad and Bareilly: Rs 14,705.56, with 561 fewer minutes late. Its operating cost is Rs 518.88, less than waiting's because the detour avoids the Yamuna and Agra–Lucknow expressway tolls and the hours spent holding.

## What the toll change did

The earlier results charged national highways the 2008 base rate of Rs 2.20 a km for a 2-axle truck. The rate card now uses Rs 5.25 a km, worked out from one plaza's 2026-27 fee (Rs 385 at the Anantram plaza on NH-19 over its 73.325 km, as listed by third-party FASTag sites; sources in [assumptions](assumptions.md#recovery-costs)). Headline figures, 1,000 scenarios, network recovery:

|                                         |           Rs 2.20 a km (before) |              Rs 5.25 a km (now) |
| --------------------------------------- | ------------------------------: | ------------------------------: |
| Orders on time (waiting: 23,869)        |                          24,023 |                          24,036 |
| Unfulfilled (waiting: 1,683)            |                           1,469 |                           1,469 |
| Total cost (waiting: Rs 1,25,21,622.57) |               Rs 1,45,80,241.44 |               Rs 1,50,31,217.12 |
| Detours followed                        |                             339 |                             284 |
| Cheaper than waiting, like for like     | 221 of 872 days, Rs 8,31,791.37 | 187 of 872 days, Rs 5,49,131.36 |
| Of which lower operating cost           |                  Rs 2,93,164.10 |                    Rs 13,948.99 |

The earlier "lower operating cost" was mostly tolls avoided at the understated rate. At the current rate the engine detours less often, delivers 13 more orders on time than before and costs more in all.

## Limits of what is measured

- **The national-highway toll is one plaza's per-km fee applied everywhere.** Rs 5.25 a km is the four-lane fee at one NH-19 plaza; two-lane highways are charged less (60%) and bridges and bypasses more, so a given detour's toll can be off either way.
- **The late penalties are invented contract terms**, and they carry almost all of network recovery's like-for-like advantage. With smaller penalties it would be cheaper less often.

- Warehouse substitution's handling, storage, dispatch, vehicle and replenishment rates are assumptions derived from published 3PL and freight rates, not quotes: a dearer real rate would make network recovery substitute less often.
- The fog is fully known when the policies decide and nothing new happens afterwards, and each policy decides once. Real fog forecasts change; the benchmark measures the decision, not forecasting.
- An undelivered order's late penalty is counted only to the end of the day, so a cost with undelivered orders is a lower bound. That is why such scenarios are compared by count, not in rupees.
- Decision times are wall-clock times of the engine work on this machine, not of the deployed Lambda.

## Simulated inputs

The benchmark fixture (`data/scenarios/benchmark.json`: 5 warehouses, 15 trucks, 30 orders, stock, deadlines, penalties), the fog scenarios and their shares (typical, mild, severe), the competing orders, and the warehouse operating times (`data/scenarios/warehouse.json`) are all simulated or labelled assumptions. Roads are OSM-based (© OpenStreetMap contributors, routed by OSRM). The rates are the corridor's rate card in `data/rates.json`, each with its source or its assumption label.
