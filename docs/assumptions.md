# Assumptions

What the demo takes as given, and where a number came from. Everything here is synthetic unless it says otherwise.

## Network and roads

- The demo is a fictional distributor on the Delhi–Lucknow winter fog corridor: Delhi DC, Agra warehouse, Etawah transfer hub, Kanpur DC, a Lucknow city hospital and a Jaipur store. The company, its stock, trucks, orders, deadlines and penalties are invented. The towns and roads are real.
- **Roads are OSM-based route geometry and distance, not verified truck routes.** `scripts/capture-roads.ts --fetch` asked the public OSRM demo server (router.project-osrm.org, `driving` profile, which is a car profile) for each road once, on the date in `data/roads.json` (`capturedOn`). The raw responses, the exact request URLs and the capture time are kept in `data/osm/capture.json`. Route data © OpenStreetMap contributors.
- Each road's length is OSRM's distance for it. Its line on the map is OSRM's geometry simplified to at most 150 points.
- Every captured road is checked before it is used: it must follow its corridor (within 3% of the corridor's length between the same two points), every request point must snap within 500 m of a road, and a set share of its distance must be on the roads it is meant to follow (for example 90% on the Yamuna Expressway). The share is lower for roads through towns, where OpenStreetMap leaves some streets unnamed; the thresholds are in `scripts/lib/roads.ts`.
- Two routes were steered with via points: Etawah to Kanpur through Auraiya (NH19), and the alternate route through Moradabad and Bareilly (NH9, NH530, NH30). Without them OSRM chooses the Agra–Lucknow Expressway and the newer Ganga Expressway.
- **Truck times are estimates.** Each stretch of a road, as OSRM names it, is classed as expressway (its name says Expressway, or an NE route number), national highway (an NH number), state road (an SH number) or town and city street (anything else). The assumed average speeds for a loaded truck in winter are 55, 40, 30 and 20 km/h. These are planning assumptions, not speed limits or measurements. OSRM's own durations are not used, because they are for cars.
- The app never calls OSRM. `node scripts/capture-roads.ts` without `--fetch` rebuilds `data/roads.json`, the fog belts and the place coordinates from the stored capture, and a test checks that the committed files are exactly what it produces.
- Places sit where their corridor passes them: Etawah transfer hub is on the Agra–Lucknow Expressway north-east of the town, and Moradabad and Bareilly are points on the highway at each city.
- `validateNetwork` rejects a road whose stated length is outside 0.95–1.6 times its line, or whose ends are more than 2 km from the places it joins.
- Engine tests use a separate small synthetic network (`tests/fixtures/synthetic/`) with fixed round travel times, so their expected minutes can be worked out by hand and do not change when the corridor's road data does.
- Times are whole simulation minutes. A truck moves along its route at a constant speed on each road, and does not stop at junctions.

## Clock

- Minute 0 is 05:00 IST on the demo day; the day ends at minute 1440. The clock stops there.
- Speed is simulation minutes per real second: 1, 5, 10 (default), 30 or 60. At 10, the day takes 2 minutes 24 seconds.
- A shipment departs at its planned minute and arrives when its route timeline ends. Its reserved units leave the origin warehouse at departure; at a warehouse destination they become available stock on arrival.
- The browser corrects its clock by the server's time from the last response. Network latency is ignored, so the browser can run ahead or behind by up to one request's round trip: at the default speed, a 200 ms round trip is 2 simulation minutes. This only affects what is drawn; the server settles every command at its own time.
- Reset reloads the fixture as the deployed code defines it. A run created before a fixture change resets to the new fixture.

## Fog

- Fog belts (`data/scenarios/fog.json`) are illustrative areas where winter fog is common: the Yamuna Expressway from Jewar to Agra, the Agra–Lucknow Expressway from Agra to Etawah and from Etawah to Kannauj, and the Rohilkhand belt from Moradabad to Bareilly. Each is drawn 8 km either side of the roads it follows. They are not weather data.
- A road is in a zone when at least a third of its length lies inside it; the whole road is then affected. On the demo corridor roads are cut where a belt starts and ends, so every road is either at least 90% inside a belt or at most 10%, and the one-third rule never has to decide. A test enforces this.
- Fog is a what-if the user chooses, not a forecast: real winter fog can cover most of the plain between Delhi and Lucknow, while the demo lets fog form only in these belts. The fog form opens on dense fog (40% speed) on the Yamuna Expressway belt for 4 hours from now; what it does to orders is computed from the run's state.
- Fog effects are chosen by the user: 25%, 40% or 60% of normal speed, or the roads closed. Real fog varies along a road and over time; here it is uniform over a zone for its whole window.
- Fog can be added only from the current minute onward. Forecasts are modelled as fog that starts later; a closure is known to trucks from the minute it is added.
- Warehouses, the hub and junctions marked as truck stops (Jewar and Mathura on the Yamuna Expressway, Moradabad, Bareilly) are permitted holding points. Customer sites and the other junctions are not. Which points are permitted is a demo assumption.
- The deadline type (hard or soft) is shown but does not change the ETA. Costs and penalties come with recovery planning.

## Map

- The faded background map is OpenStreetMap's standard tile layer, greyed out and shown with its attribution. The OpenStreetMap Foundation's tile policy allows light use like this demo with attribution; heavier use would need a tile provider or self-hosted tiles.
- If the background fails to load, the page says so and the map still shows the roads, places and trucks, which come from the run itself.
- MapLibre GL JS (BSD-3-Clause) draws the map. It needs WebGL; without it, the page says so and the tables show the same state.
