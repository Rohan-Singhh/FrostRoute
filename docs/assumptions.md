# Assumptions

What the demo takes as given, and where a number came from. Everything here is synthetic unless it says otherwise.

## Network and roads

- The winter-corridor network (`data/network.json`) is invented for the demo: warehouses, stock, trucks, orders, deadlines and penalties. Place names are real towns, and coordinates are approximate.
- The roads (`data/roads.json`) are hand-drawn approximations of the real corridors, not survey data. Each shape follows the towns on its route.
- Road length is the drawn line times 1.15, to allow for curves the drawing leaves out. `validateNetwork` rejects a road whose stated length is outside 0.95–1.6 times its drawn line, or whose ends are more than 2 km from the places it joins.
- Travel time assumes a loaded truck in winter: 50 km/h on highways, 40 km/h on state roads, 25 km/h in cities. These speeds are planning assumptions, not measured.
- Times are whole simulation minutes. A truck moves along its route at a constant speed on each road, and does not stop at junctions.

## Clock

- Minute 0 is 05:00 IST on the demo day; the day ends at minute 1440. The clock stops there.
- Speed is simulation minutes per real second: 1, 5, 10 (default), 30 or 60. At 10, the day takes 2 minutes 24 seconds.
- A shipment departs at its planned minute and arrives when its route timeline ends. Its reserved units leave the origin warehouse at departure; at a warehouse destination they become available stock on arrival.
- The browser corrects its clock by the server's time from the last response. Network latency is ignored, so the browser can run ahead or behind by up to one request's round trip: at the default speed, a 200 ms round trip is 2 simulation minutes. This only affects what is drawn; the server settles every command at its own time.
- Reset reloads the fixture as the deployed code defines it. A run created before a fixture change resets to the new fixture.

## Map

- The faded background map is OpenStreetMap's standard tile layer, greyed out and shown with its attribution. The OpenStreetMap Foundation's tile policy allows light use like this demo with attribution; heavier use would need a tile provider or self-hosted tiles.
- If the background fails to load, the page says so and the map still shows the roads, places and trucks, which come from the run itself.
- MapLibre GL JS (BSD-3-Clause) draws the map. It needs WebGL; without it, the page says so and the tables show the same state.
