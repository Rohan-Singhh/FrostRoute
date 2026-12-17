# Benchmark results

Measured results of `scripts/benchmark.ts`: the same seeded fog scenarios run through three dispatch policies, each scored on what actually happened by the end of the simulated day. **Everything here is simulated**: the network, stock, trucks, orders, deadlines, penalties and fog are invented (see [assumptions](assumptions.md#benchmark)). The roads are the demo corridor's OSM-based roads, and the rates are the corridor's rate card (published figures and labelled assumptions, as in [assumptions](assumptions.md#recovery-costs)). Every cost now has a figure, so every scenario's cost is complete.

## How these were run

```sh
npm run benchmark -- --runs 100 --seed 17
node scripts/benchmark.ts --runs 100 --seed 17     # the same; use this on Windows PowerShell 5.1, which drops the --
node scripts/benchmark.ts --runs 1000 --seed 17
```

- **Seed** 17. **Sample sizes** 100 scenarios (79 typical, 13 severe, 8 mild) and 1,000 scenarios (799 typical, 97 severe, 104 mild). Each scenario has 30 orders, so 3,000 and 30,000 order outcomes per policy.
- **Code.** Commit `df727e68be4cd1205cbc4304d7805e6cf8d02f01` ("feat: truck breakdowns with relief runs, ..."), run with only documentation changes uncommitted (the script reports this as "with uncommitted changes"). That commit priced the five warehouse and vehicle rates that were unknown before, so these results replace the earlier ones.
- **Machine.** This development container, Node.js v22.23.5 (the repository asks for Node 24; the benchmark ran on what was installed). Timings will differ elsewhere.
- **Reproducibility.** Every non-timing result is hashed into a digest. Each run was made twice and gave the same digest both times: `9cb0050e552d9cbbbb538429b3f54741fca467a2ffad0c3033b549c7a10019cb` for 100 scenarios and `c6c33c2b120c5cb33d7b7f4f9c5f647ce44c01bede23474df6ec1adf428f53f4` for 1,000. Only the decision times change between runs. The test `tests/scenarios/invariants.test.ts` also runs a 12-scenario sample twice and requires identical results.
- **Runtime.** 12.4 s for 100 scenarios and 127.1 s for 1,000, for all three policies, the end-of-day simulation and every invariant check.

## The three policies

- **Waiting**: every truck keeps to its planned roads, holding for closures and driving slowly through slowdowns. What happens if nobody acts.
- **Fastest feasible routing**: for each order at risk, the road route (planned roads or any detour) that delivers it soonest without using a closed road, whatever it costs. Trucks only, no stock moves.
- **Network recovery**: the engine's recommended plan for each order at risk, ranked by the same rules the page uses (waiting, detours, warehouse substitution, passing-truck pickup, split).

Each policy starts from the same state, sees the same fog (announced at the decision minute) and has the same permissions. None accepts another order's lateness on a dispatcher's behalf. Details: [assumptions](assumptions.md#benchmark).

## 100 scenarios, seed 17

| Policy                   | Orders on time | Late | Unfulfilled | Hard deadlines missed | Minutes late | Extra km charged | Cost            | Violations | Decision time p50 / p95 |
| ------------------------ | -------------: | ---: | ----------: | --------------------: | -----------: | ---------------: | --------------- | ---------: | ----------------------- |
| Waiting                  |          2,374 |  407 |         219 |                   252 |      213,569 |              0.0 | Rs 14,12,809.57 |          0 | 2.7 ms / 6.1 ms         |
| Fastest feasible routing |          2,375 |  416 |         209 |                   252 |      199,460 |          4,206.4 | Rs 13,76,421.75 |          0 | 3.9 ms / 6.8 ms         |
| Network recovery         |          2,388 |  417 |         195 |                   251 |      194,853 |          7,356.3 | Rs 16,61,930.90 |          0 | 5.9 ms / 13.1 ms        |

Out of 3,000 orders per policy. The cost column adds up every scenario's cost and is **not** a fair comparison by itself: where network recovery delivers orders the others leave undelivered, it pays for the trucks and stock that deliver them, while an undelivered order's late penalty is only counted to the day's end. The like-for-like comparisons are below.

Plans followed: waiting 206 waits (92 orders could not arrive today whatever the truck did); fastest routing 39 detours and 170 waits (89 with nothing possible); network recovery 27 detours, 14 warehouse substitutions and 182 waits (75 with nothing possible). With warehouse handling, a vehicle trip and restocking now priced (about Rs 20,000 for 100 cartons), a substitution is chosen only where it pays for itself or delivers an order that would otherwise miss the day.

### Like-for-like cost comparisons

A pair of policies is compared on cost only in scenarios where both left the same orders undelivered. Otherwise the scenario is counted, not priced.

| Comparison                  | Compared | Cheaper | Tied | Dearer | Total saving over compared scenarios | Not compared: different orders undelivered  |
| --------------------------- | -------: | ------: | ---: | -----: | ------------------------------------ | ------------------------------------------- |
| Network recovery vs waiting |       84 |      18 |   66 |      0 | Rs 73,977.38                         | 16 (network delivered more in all 16)       |
| Network recovery vs fastest |       87 |      14 |   73 |      0 | Rs 48,871.86                         | 13 (network delivered more in all 13)       |
| Fastest routing vs waiting  |       97 |      16 |   72 |      9 | Rs 37,895.28                         | 3 (fastest routing delivered more in all 3) |

Of network recovery's Rs 73,977.38 against waiting, Rs 30,764.16 is lower operating cost (the net of extra distance, tolls avoided on detours, idle hours not spent and the warehouse costs of substitutions) and Rs 43,213.22 is lower late penalties. See the limitation below before reading the operating part as a saving.

### Ties and failures

- **Failures: 0.** No scenario broke an invariant under any policy: the stock ledger total of each product was unchanged at the decision minute, every whole hour and the day's end; `validateNetwork` found nothing; no truck entered a closed road; no order that was not at risk ended late or undelivered; every planned order arrived at its forecast minute; and no plan the engine called possible was refused when applied.
- **Ties.** 18 scenarios had nothing at risk, so all three policies did the same. In 45 scenarios network recovery chose to wait for every order at risk. Ties are counted in the table above.
- **Hard deadlines missed** are the fog's doing, not a policy breaking a rule: an order already at risk when the policies decide may still be late. A policy making an order late that was not at risk would be a violation, and there were none.

## 1,000 scenarios, seed 17

| Policy                   | Orders on time |  Late | Unfulfilled | Hard deadlines missed | Minutes late | Extra km charged | Cost              | Violations | Decision time p50 / p95 |
| ------------------------ | -------------: | ----: | ----------: | --------------------: | -----------: | ---------------: | ----------------- | ---------: | ----------------------- |
| Waiting                  |         23,869 | 4,448 |       1,683 |                 2,515 |    1,851,044 |              0.0 | Rs 1,25,21,622.57 |          0 | 2.8 ms / 5.5 ms         |
| Fastest feasible routing |         23,908 | 4,489 |       1,603 |                 2,507 |    1,699,810 |         49,904.4 | Rs 1,21,97,206.65 |          0 | 3.9 ms / 7.2 ms         |
| Network recovery         |         24,023 | 4,508 |       1,469 |                 2,481 |    1,659,909 |         67,285.6 | Rs 1,45,80,241.44 |          0 | 6.0 ms / 12.1 ms        |

Out of 30,000 orders per policy. Network recovery followed 339 detours, 134 warehouse substitutions and 1,924 waits (545 orders with nothing possible); fastest routing 475 detours and 1,788 waits (679 with nothing possible); waiting 2,241 waits (701 with nothing possible). No pickup or split was followed in these scenarios. Breakdowns, pile-ups and speed limits are not part of the benchmark's scenarios: it measures fog.

| Comparison                  | Compared | Cheaper | Tied | Dearer | Total saving over compared scenarios | Not compared: different orders undelivered    |
| --------------------------- | -------: | ------: | ---: | -----: | ------------------------------------ | --------------------------------------------- |
| Network recovery vs waiting |      872 |     221 |  651 |      0 | Rs 8,31,791.37                       | 128 (network delivered more in all 128)       |
| Network recovery vs fastest |      892 |     154 |  738 |      0 | Rs 6,48,270.01                       | 108 (network delivered more in all 108)       |
| Fastest routing vs waiting  |      978 |     210 |  665 |    103 | Rs 2,69,117.98                       | 22 (fastest routing delivered more in all 22) |

Of network recovery's Rs 8,31,791.37 against waiting, Rs 2,93,164.10 is lower operating cost and Rs 5,38,627.27 lower late penalties. Failures: 0. Scenarios with nothing at risk: 144; network recovery waited for every order in 492.

## Cases worth looking at

All from seed 17; any of them can be rerun, because scenario _n_ of a seed is the same whatever the sample size.

- **Waiting wins: scenario 2.** At 06:55 IST slowdowns are announced on the Moradabad–Bareilly belt (to 20% and 30% of normal speed) and the Etawah–Kannauj belt (30%). Eight orders on four trucks are at risk. Waiting costs Rs 14,471.14. Fastest routing sends Truck 5 round by Kanpur and Truck 4 back through Delhi onto the expressways: 400.3 km more and 639 fewer minutes late, but Rs 20,229.59, because the extra kilometres and tolls cost more than the lateness they save. Network recovery waits, so it costs the same as waiting. Waiting beat fastest routing in 9 of the 100 scenarios and 103 of the 1,000.
- **No possible recovery: scenario 6.** A severe day: at 05:25 IST every fog belt closes until the end of the day. Under waiting and fastest routing 17 orders cannot arrive today; no detour avoids every closed road. Network recovery also finds nothing possible for five trucks' orders, but delivers two more orders by warehouse substitution (Kanpur supplies Lucknow, whose road is open, and Agra supplies Jaipur), leaving 15 undelivered. It costs Rs 1,09,590.53 against waiting's Rs 70,209.43, the price of the two trucks, the warehouse work and the restocking that deliver those two orders; because the policies leave different orders undelivered, it is not compared in rupees. Network recovery found no possible plan for some order in 14 of the 100 scenarios and 106 of the 1,000.
- **Network recovery saves: scenario 10.** At 05:10 IST the Jewar–Agra belt closes until 16:00 and the Etawah–Kannauj belt slows. Waiting costs Rs 19,742.22. Network recovery (here the same as fastest routing) sends Truck 1 and Truck 11 by Moradabad and Bareilly: Rs 11,922.82, with 561 fewer minutes late. Its operating cost is negative (Rs −2,263.86) because the detour avoids the Yamuna and Agra–Lucknow expressway tolls; see the limitation below.

## One limitation to keep in mind

**The national-highway toll rate is the 2008 statutory base (Rs 2.20/km)**, the only one found; today's plaza rates are higher. Detours that leave the expressways for national highways therefore look cheaper than they are, and part of every "lower operating cost" above is tolls avoided at that understated rate. The late-penalty part of the savings does not depend on it.

Other limits of what is measured:

- Warehouse substitution's handling, storage, dispatch, vehicle and replenishment rates are assumptions derived from published 3PL and freight rates, not quotes: a dearer real rate would make network recovery substitute less often.
- The fog is fully known when the policies decide and nothing new happens afterwards, and each policy decides once. Real fog forecasts change; the benchmark measures the decision, not forecasting.
- An undelivered order's late penalty is counted only to the end of the day, so a cost with undelivered orders is a lower bound. That is why such scenarios are compared by count, not in rupees.
- Decision times are wall-clock times of the engine work on this machine, not of the deployed Lambda.

## Simulated inputs

The benchmark fixture (`data/scenarios/benchmark.json`: 5 warehouses, 15 trucks, 30 orders, stock, deadlines, penalties), the fog scenarios and their shares (typical, mild, severe), the competing orders, and the warehouse operating times (`data/scenarios/warehouse.json`) are all simulated or labelled assumptions. Roads are OSM-based (© OpenStreetMap contributors, routed by OSRM). The rates are the corridor's rate card in `data/rates.json`, each with its source or its assumption label.
