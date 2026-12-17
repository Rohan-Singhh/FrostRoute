# Benchmark results

Measured results of `scripts/benchmark.ts`: the same seeded fog scenarios run through three dispatch policies, each scored on what actually happened by the end of the simulated day. **Everything here is simulated**: the network, stock, trucks, orders, deadlines, penalties and fog are invented (see [assumptions](assumptions.md#benchmark)). The roads are the demo corridor's OSM-based roads, and the rates are the corridor's rate card (sourced rates, labelled assumptions and unknowns, as in [assumptions](assumptions.md#recovery-costs)).

## How these were run

```sh
npm run benchmark -- --runs 100 --seed 17
node scripts/benchmark.ts --runs 100 --seed 17     # the same; use this on Windows PowerShell 5.1, which drops the --
node scripts/benchmark.ts --runs 1000 --seed 17
```

- **Seed** 17. **Sample sizes** 100 scenarios (79 typical, 13 severe, 8 mild) and 1,000 scenarios (799 typical, 97 severe, 104 mild). Each scenario has 30 orders, so 3,000 and 30,000 order outcomes per policy.
- **Code.** These are results of the uncommitted working tree: `HEAD` was `1e0d05f4700b39bcf8398abfb4902aedd59931d6` with this checkpoint's changes not yet committed (the script reports this as "with uncommitted changes"). The commit "test: benchmark recovery against waiting and fastest feasible routing" holds the same code.
- **Machine.** This development container, Node.js v22.23.5 (the repository asks for Node 24; the benchmark ran on what was installed). Timings will differ elsewhere.
- **Reproducibility.** Every non-timing result is hashed into a digest. Each run was made twice and gave the same digest both times: `8adb0ba2137721f5174d6596fe28e8ca827cdf3cc273ea7e0378cc5e9c666653` for 100 scenarios and `0386f2277f24e22f180c2cf074a0518918ef55ef932f7e7db0595f3e0c7fa5be` for 1,000. Only the decision times change between runs (in the second 100-scenario run the network policy's p95 was 14.3 ms instead of 13.3 ms). The test `tests/scenarios/invariants.test.ts` also runs a 12-scenario sample twice and requires identical results.
- **Runtime.** 12.0 s for 100 scenarios and 123.2 s for 1,000, for all three policies, the end-of-day simulation and every invariant check.

## The three policies

- **Waiting**: every truck keeps to its planned roads, holding for closures and driving slowly through slowdowns. What happens if nobody acts.
- **Fastest feasible routing**: for each order at risk, the road route (planned roads or any detour) that delivers it soonest without using a closed road, whatever it costs. Trucks only, no stock moves.
- **Network recovery**: the engine's recommended plan for each order at risk, ranked by the same rules the page uses (waiting, detours, warehouse substitution, passing-truck pickup, split).

Each policy starts from the same state, sees the same fog (announced at the decision minute) and has the same permissions. None accepts another order's lateness on a dispatcher's behalf. Details: [assumptions](assumptions.md#benchmark).

## 100 scenarios, seed 17

| Policy                   | Orders on time | Late | Unfulfilled | Hard deadlines missed | Minutes late | Extra km charged | Cost (known)    | Partial cost in | Violations | Decision time p50 / p95 |
| ------------------------ | -------------: | ---: | ----------: | --------------------: | -----------: | ---------------: | --------------- | --------------: | ---------: | ----------------------- |
| Waiting                  |          2,374 |  407 |         219 |                   252 |      213,569 |              0.0 | Rs 14,12,808.22 |     0 scenarios |          0 | 2.4 ms / 5.8 ms         |
| Fastest feasible routing |          2,375 |  416 |         209 |                   252 |      199,460 |          4,206.4 | Rs 13,76,421.75 |     0 scenarios |          0 | 3.4 ms / 6.2 ms         |
| Network recovery         |          2,401 |  404 |         195 |                   238 |      189,272 |          8,661.1 | Rs 13,78,491.38 |    25 scenarios |          0 | 6.4 ms / 13.3 ms        |

Out of 3,000 orders per policy. The cost column adds up every scenario's known cost and is **not** a fair comparison by itself: network recovery's total leaves out unknown costs in 25 scenarios, and an undelivered order's late penalty is only counted to the day's end. The like-for-like comparisons are below.

Plans followed: waiting 206 waits (92 orders could not arrive today whatever the truck did); fastest routing 39 detours and 170 waits (89 with nothing possible); network recovery 27 detours, 27 warehouse substitutions and 169 waits (75 with nothing possible).

### Like-for-like cost comparisons

A pair of policies is compared on cost only in scenarios where both costs are complete (no unknown rate) and both left the same orders undelivered. Otherwise the scenario is counted, not priced.

| Comparison                  | Compared | Cheaper | Tied | Dearer | Total saving over compared scenarios | Not compared: unknown cost | Not compared: different orders undelivered  |
| --------------------------- | -------: | ------: | ---: | -----: | ------------------------------------ | -------------------------: | ------------------------------------------- |
| Network recovery vs waiting |       72 |      13 |   59 |      0 | Rs 45,106.89                         |                         12 | 16 (network delivered more in all 16)       |
| Network recovery vs fastest |       75 |      12 |   63 |      0 | Rs 48,337.40                         |                         12 | 13 (network delivered more in all 13)       |
| Fastest routing vs waiting  |       97 |      16 |   72 |      9 | Rs 37,893.93                         |                          0 | 3 (fastest routing delivered more in all 3) |

Of network recovery's Rs 45,106.89 against waiting, Rs 17,200.29 is lower operating cost (the net of extra distance, tolls avoided on detours and idle hours not spent) and Rs 27,906.60 is lower late penalties. See the limitation below before reading the operating part as a saving.

### Ties and failures

- **Failures: 0.** No scenario broke an invariant under any policy: the stock ledger total of each product was unchanged at the decision minute, every whole hour and the day's end; `validateNetwork` found nothing; no truck entered a closed road; no order that was not at risk ended late or undelivered; every planned order arrived at its forecast minute; and no plan the engine called possible was refused when applied.
- **Ties.** 18 scenarios had nothing at risk, so all three policies did the same. In 38 scenarios network recovery chose to wait for every order at risk. Ties are counted in the table above.
- **Hard deadlines missed** are the fog's doing, not a policy breaking a rule: an order already at risk when the policies decide may still be late. A policy making an order late that was not at risk would be a violation, and there were none.

## 1,000 scenarios, seed 17

| Policy                   | Orders on time |  Late | Unfulfilled | Hard deadlines missed | Minutes late | Extra km charged | Cost (known)      | Partial cost in | Violations | Decision time p50 / p95 |
| ------------------------ | -------------: | ----: | ----------: | --------------------: | -----------: | ---------------: | ----------------- | --------------: | ---------: | ----------------------- |
| Waiting                  |         23,869 | 4,448 |       1,683 |                 2,515 |    1,851,044 |              0.0 | Rs 1,25,21,614.47 |     0 scenarios |          0 | 2.5 ms / 5.2 ms         |
| Fastest feasible routing |         23,908 | 4,489 |       1,603 |                 2,507 |    1,699,810 |         49,904.4 | Rs 1,21,97,202.60 |     0 scenarios |          0 | 3.6 ms / 7.2 ms         |
| Network recovery         |         24,135 | 4,396 |       1,469 |                 2,369 |    1,614,670 |         77,591.4 | Rs 1,18,77,738.19 |   213 scenarios |          0 | 5.7 ms / 11.8 ms        |

Out of 30,000 orders per policy. Network recovery followed 325 detours, 246 warehouse substitutions, 3 passing-truck pickups and 1,820 waits (545 orders with nothing possible); fastest routing 475 detours and 1,788 waits (679 with nothing possible); waiting 2,241 waits (701 with nothing possible). No split was followed in these scenarios (a split is considered only for a truck carrying a single load, and only when no single warehouse can send the whole load).

| Comparison                  | Compared | Cheaper | Tied | Dearer | Total saving over compared scenarios | Not compared: unknown cost | Not compared: different orders undelivered    |
| --------------------------- | -------: | ------: | ---: | -----: | ------------------------------------ | -------------------------: | --------------------------------------------- |
| Network recovery vs waiting |      769 |     168 |  601 |      0 | Rs 5,74,003.03                       |                        103 | 128 (network delivered more in all 128)       |
| Network recovery vs fastest |      787 |     135 |  652 |      0 | Rs 5,87,473.50                       |                        105 | 108 (network delivered more in all 108)       |
| Fastest routing vs waiting  |      978 |     210 |  665 |    103 | Rs 2,69,113.93                       |                          0 | 22 (fastest routing delivered more in all 22) |

Of network recovery's Rs 5,74,003.03 against waiting, Rs 1,82,875.39 is lower operating cost and Rs 3,91,127.64 lower late penalties. Failures: 0. Scenarios with nothing at risk: 144; network recovery waited for every order in 442.

## Cases worth looking at

All from seed 17; any of them can be rerun, because scenario _n_ of a seed is the same whatever the sample size.

- **Waiting wins: scenario 2.** At 06:55 IST slowdowns are announced on the Moradabad–Bareilly belt (to 20% and 30% of normal speed) and the Etawah–Kannauj belt (30%). Eight orders on four trucks are at risk. Waiting costs Rs 14,471.14. Fastest routing sends Truck 5 round by Kanpur and Truck 4 back through Delhi onto the expressways: 400.3 km more and 639 fewer minutes late, but Rs 20,229.59, because the extra kilometres and tolls cost more than the lateness they save. Network recovery waits, so it costs the same as waiting. Waiting beat fastest routing in 9 of the 100 scenarios and 103 of the 1,000.
- **No possible recovery: scenario 6.** A severe day: at 05:25 IST every fog belt closes until the end of the day. Under waiting and fastest routing 17 orders cannot arrive today; no detour avoids every closed road. Network recovery also finds nothing possible for five trucks' orders, but delivers two more orders by warehouse substitution (Kanpur supplies Lucknow, whose road is open, and Agra supplies Jaipur), leaving 15 undelivered. Its cost is partial (the substitutions' handling, storage, dispatch, vehicle and replenishment rates are unknown), so it is not compared in rupees. Network recovery found no possible plan for some order in 14 of the 100 scenarios and 106 of the 1,000.
- **Network recovery saves: scenario 10.** At 05:10 IST the Jewar–Agra belt closes until 16:00 and the Etawah–Kannauj belt slows. Waiting costs Rs 19,742.22. Network recovery (here the same as fastest routing) sends Truck 1 and Truck 11 by Moradabad and Bareilly: Rs 11,922.82, with 561 fewer minutes late. Its operating cost is negative (Rs −2,263.86) because the detour avoids the Yamuna and Agra–Lucknow expressway tolls; see the limitation below.

## One limitation to keep in mind

**The national-highway toll rate is the 2008 statutory base (Rs 2.20/km)**, the only one found; today's plaza rates are higher. Detours that leave the expressways for national highways therefore look cheaper than they are, and part of every "lower operating cost" above is tolls avoided at that understated rate. The late-penalty part of the savings does not depend on it.

Other limits of what is measured:

- Warehouse substitution's handling, storage, dispatch, vehicle and replenishment rates are unknown on the corridor, so scenarios where network recovery used it are never compared in rupees (25 of 100, 213 of 1,000 have a partial cost). Their effect shows only in the order counts.
- The fog is fully known when the policies decide and nothing new happens afterwards, and each policy decides once. Real fog forecasts change; the benchmark measures the decision, not forecasting.
- An undelivered order's late penalty is counted only to the end of the day, so a cost with undelivered orders is a lower bound. That is why such scenarios are compared by count, not in rupees.
- Decision times are wall-clock times of the engine work on this machine, not of the deployed Lambda.

## Simulated inputs

The benchmark fixture (`data/scenarios/benchmark.json`: 5 warehouses, 15 trucks, 30 orders, stock, deadlines, penalties), the fog scenarios and their shares (typical, mild, severe), the competing orders, and the warehouse operating times (`data/scenarios/warehouse.json`) are all simulated or labelled assumptions. Roads are OSM-based (© OpenStreetMap contributors, routed by OSRM). The rates are the corridor's rate card in `data/rates.json`, each with its source or its assumption label.
