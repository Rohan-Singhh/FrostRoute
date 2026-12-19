import { expect, test, type Page, type Route } from "@playwright/test";
import {
  approvePicked,
  at,
  choose,
  customise,
  expectClockHeld,
  expectStep,
  resultFor,
  serverMinute,
  shownMinute,
  startDay,
  startRun,
  tap,
} from "./flow";

/**
 * The scenario matrix (S1–S12): each row of the plan, from a visitor's side.
 * The clock runs at one simulated hour a real second, so the waits here are
 * short; "the clock doesn't move" is checked over 8 real seconds (8 hours of
 * the simulated day if it were running).
 */

const HOSPITAL = "Lucknow city hospital";

const decision = (page: Page) => page.getByTestId("decision-banner");
const atRisk = (page: Page) => page.getByTestId("at-risk");
const disruptions = (page: Page) => page.getByTestId("disruptions");
const headline = (page: Page) =>
  page.getByTestId("day-headline").filter({ visible: true });

test("S1 guided fog: paused at 05:00, cheapest on-time plan first, approve, all on time", async ({
  page,
}) => {
  await startRun(page);
  await expect(page.getByTestId("preset-fog")).toHaveAttribute(
    "data-picked",
    "true",
  );
  await startDay(page);
  await expect(decision(page)).toHaveText("Decision needed at 05:00");
  await expect(page.getByTestId("minutes-late")).toHaveText("1 h 3 min late");
  await expect(page.getByTestId("situation")).toContainText(
    "They now arrive at 17:33",
  );
  // Reading takes time: nothing moves, on screen or on the server.
  await expectClockHeld(page, 0, 8_000);

  await tap(page.getByTestId("open-plans"));
  await expectStep(page, 4);
  await expect(page.getByTestId("policy-rule")).toContainText(
    "must arrive by 16:30",
  );
  const first = page.locator("[data-option][data-selected=true]");
  await expect(first).toHaveCount(1);
  await expect(first.getByTestId("first-choice-badge")).toHaveText(
    "Cheapest plan that meets 16:30",
  );
  await expect(first).toContainText("Meets the deadline");
  await expect(first.getByTestId("plan-extra-cost")).toHaveText("₹22,540");
  // The badge sits on the plan shown first.
  await expect(page.locator("[data-option]").first()).toHaveAttribute(
    "data-selected",
    "true",
  );
  await expectClockHeld(page, 0, 0);

  await approvePicked(page);
  await expectStep(page, 5);
  await expect(headline(page)).toHaveText("All deliveries on time", {
    timeout: 60_000,
  });
  await expect(resultFor(page, HOSPITAL)).toContainText("Delivered on time");
  // One comparison: waiting → the plan → its cost → the other deliveries.
  const compare = page.getByTestId("compare-ORD-1");
  await expect(compare).toHaveAttribute("data-recovered", "true");
  await expect(compare.getByTestId("without-recovery")).toContainText("17:33");
  await expect(compare.getByTestId("without-recovery")).toContainText(
    "1 h 3 min late",
  );
  await expect(compare.getByTestId("with-recovery")).toContainText("met 16:30");
  await expect(compare.getByTestId("recovery-cost")).toContainText("₹22,540");
  await expect(compare.getByTestId("other-deliveries")).toContainText(
    "Not affected",
  );
  // The story stops when the deliveries are in: the last one at 14:08.
  await expectClockHeld(page, at("14:08"), 1_500);
});

test("S2 fog, continue without intervention: delivered late by 1 h 3 min, replay returns to the decision", async ({
  page,
}) => {
  await startRun(page);
  await startDay(page);
  await expect(decision(page)).toHaveText("Decision needed at 05:00");
  await tap(page.getByTestId("continue-without"));
  await expect(page.getByTestId("continuing")).toBeVisible();

  await expectStep(page, 5, 60_000);
  await expect(headline(page)).toHaveText("Completed with 1 missed deadline");
  const hospital = resultFor(page, HOSPITAL);
  await expect(hospital).toHaveAttribute("data-state", "delivered-late");
  await expect(hospital).toContainText("Delivered late (by 1 h 3 min)");
  await expect(hospital).toContainText("Arrived 17:33");
  await expect(page.getByTestId("compare-ORD-1")).toHaveAttribute(
    "data-recovered",
    "false",
  );
  await expect(hospital).toContainText("1 h 3 min late, missed 16:30");
  await expect(page.locator("body")).not.toContainText(/no harm/i);
  // Doing nothing is not free: the delay's cost, penalty included.
  await expect(page.getByTestId("day-cost")).toHaveText(
    "No recovery plan approved. The delay cost ₹683.",
  );
  await expect(hospital).toContainText(
    "the delay cost ₹683 (₹525 late penalty, ₹158 driver time)",
  );
  // The clock stopped when the late delivery arrived.
  await expectClockHeld(page, at("17:33"), 1_000);

  await tap(page.getByTestId("replay-decision"));
  await expectStep(page, 3);
  await expect(decision(page)).toHaveText("Decision needed at 05:00");
  await expect(page.getByTestId("minutes-late")).toHaveText("1 h 3 min late");
  await expectClockHeld(page, 0, 2_000);
});

test("S3 clear day: no decision, all deliveries on time", async ({ page }) => {
  await startRun(page);
  await tap(page.getByTestId("preset-clear"));
  await expect(page.getByTestId("weather-summary")).toHaveText(
    "A clear day, nothing goes wrong",
  );
  await startDay(page);
  await expect(page.getByTestId("all-clear")).toContainText("A clear day");
  await expect(page.getByTestId("kpis")).toContainText("2 of 2");
  await expect(atRisk(page)).toHaveCount(0);
  await expect(page.getByTestId("open-plans")).toHaveCount(0);

  await expectStep(page, 5, 60_000);
  await expect(headline(page)).toHaveText("All deliveries on time");
  await expect(resultFor(page, HOSPITAL)).toContainText(
    "Arrived 15:36 · met 16:30 · no extra cost",
  );
  await expect(page.locator("[data-state=delivered-late]")).toHaveCount(0);
});

test("S4 a 2-hour closure: no delivery affected, the road shows as reopened", async ({
  page,
}) => {
  await startRun(page);
  await customise(page);
  await choose(page, "hours-FOG-AGE", /^2 hours$/);
  await expect(page.getByTestId("weather-summary")).toContainText(
    "Agra → Etawah closed by fog until 07:00",
  );
  await startDay(page);
  await expect(page.getByTestId("all-clear")).toContainText(
    "No delivery affected",
  );
  await expect(page.getByTestId("kpis")).toContainText("2 of 2");
  await expect(atRisk(page)).toHaveCount(0);
  // Once 07:00 has passed, the closure reads as over.
  await expect(disruptions(page)).toContainText("Reopened at 07:00");
  await expect(disruptions(page)).not.toContainText("Closed by fog");
  await expectStep(page, 5, 60_000);
  await expect(headline(page)).toHaveText("All deliveries on time");
});

test("S5 thick fog: 17 min late, labelled Thick fog (40%)", async ({
  page,
}) => {
  await startRun(page);
  await customise(page);
  await choose(page, "how-FOG-AGE", /^Thick fog$/);
  await startDay(page);
  await expect(decision(page)).toHaveText("Decision needed at 05:00");
  await expect(page.getByTestId("minutes-late")).toHaveText("17 min late");
  await expect(atRisk(page)).toContainText("Thick fog (trucks at 40% speed)");
  await expect(disruptions(page)).toContainText("Thick fog (40%)");
  await expect(atRisk(page)).not.toContainText("closed");
  await expect(atRisk(page)).not.toContainText("Light fog");
});

test("S6 light fog and the speed limit: both labelled, 25 min late", async ({
  page,
}) => {
  await startRun(page);
  await customise(page);
  await choose(page, "how-FOG-AGE", /^Light fog$/);
  await tap(page.getByTestId("rule-speed-limit").locator("label"));
  await startDay(page);
  await expect(decision(page)).toHaveText("Decision needed at 05:00");
  await expect(page.getByTestId("minutes-late")).toHaveText("25 min late");
  await expect(disruptions(page)).toContainText("Light fog (60%)");
  await expect(disruptions(page)).toContainText("Speed limit 50 km/h");
  await expect(atRisk(page)).toContainText("Light fog (trucks at 60% speed)");
  await expect(atRisk(page)).toContainText("Trucks limited to 50 km/h");
  await expect(atRisk(page)).not.toContainText("Thick fog");
});

test("S7 engine failure: unseen before it happens, stopped when it does, never fog", async ({
  page,
}) => {
  await startRun(page);
  await tap(page.getByTestId("preset-breakdown"));
  await customise(page);
  await choose(page, "breakdown-cause", /^Engine or clutch failure/);
  // Kannauj, at 13:00: the run plays 8 real seconds before it, long enough
  // to check that nothing gives it away.
  await choose(page, "breakdown-place", /^Kannauj · 13:00$/);
  await startDay(page);

  // On the way, the day looks normal: no warning, no label, no stop named.
  await expect(page.getByTestId("day-running")).toHaveText(
    "The day runs at one hour a second.",
  );
  await expect(page.getByTestId("trouble-expected")).toHaveCount(0);
  await expect(page.getByTestId("decision-banner")).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText(
    /expected to break down|Breakdown expected|engine or clutch/i,
  );
  await expect(page.getByTestId("truck-TRK-1")).not.toContainText(/broken/);
  expect(await shownMinute(page)).toBeLessThan(480);

  await expect(decision(page)).toHaveText("Decision needed at 13:00");
  await expect(atRisk(page)).toContainText(
    "Truck 1 stopped at Kannauj: engine or clutch failure",
  );
  await expect(disruptions(page)).toContainText(
    "Truck 1 stopped: engine or clutch failure",
  );
  await expect(page.getByTestId("events")).toContainText(
    "Breakdown reported. Truck 1 stopped at Kannauj: engine or clutch failure",
  );
  await expect(page.getByTestId("truck-TRK-1")).toContainText(
    "broken down at Kannauj",
  );
  await expect(page.getByTestId("kpis")).toContainText("1 broken down");
  for (const id of ["at-risk", "kpis", "trucks", "impacts", "disruptions"]) {
    await expect(page.getByTestId(id)).not.toContainText(/fog/i);
  }
});

test("S8 pile-up at 05:00, tyre burst later: decide for the pile-up, then again when the tyre bursts", async ({
  page,
}) => {
  await startRun(page);
  await tap(page.getByTestId("preset-breakdown"));
  await customise(page);
  await tap(page.getByTestId("belt-FOG-YEW").locator("label"));
  await choose(page, "how-FOG-YEW", /^Pile-up: road closed$/);
  await choose(page, "hours-FOG-YEW", /^4 hours$/);
  await expect(page.getByTestId("weather-summary")).toContainText(
    "2 things go wrong",
  );
  await startDay(page);

  // At 05:00 only the pile-up is known: the tyre burst has not happened.
  await expect(decision(page)).toHaveText("Decision needed at 05:00");
  await expect(atRisk(page)).toContainText("closed by a pile-up until 09:00");
  await expect(disruptions(page)).toContainText(
    "Closed by a pile-up until 09:00",
  );
  await expect(page.locator("body")).not.toContainText(
    /tyre|break down|breakdown expected/i,
  );
  // Truck 1 waits at Jewar for the road: 18:03, not the 18:06 the tyre
  // burst will make it.
  await expect(page.getByTestId("situation")).toContainText(
    "They now arrive at 18:03",
  );
  await expect(page.getByTestId("minutes-late")).toHaveText("1 h 33 min late");
  await expect(atRisk(page)).not.toContainText(/fog/i);

  // No rescue of a broken-down truck is offered before it breaks down.
  await tap(page.getByTestId("open-plans"));
  await expectStep(page, 4);
  await expect(page.locator("[data-option]").first()).toBeVisible();
  await expect(page.getByTestId("plan-row-rescue")).toHaveCount(0);
  await tap(page.getByTestId("plan-row-wait"));
  await approvePicked(page);
  await expectStep(page, 5);

  // 06:33: the tyre bursts, the arrival slips past what was approved, and
  // the clock stops for a second decision.
  await expect(page.getByTestId("fix-next")).toBeVisible({ timeout: 60_000 });
  expect(await shownMinute(page)).toBe(93);
  await tap(page.getByTestId("fix-next"));
  await expectStep(page, 4);
  await expect(page.getByTestId("plan-row-rescue").first()).toBeVisible();
  await expect(page.locator("body")).toContainText("tyre burst");
  await expect(page.locator("body")).not.toContainText("fog has closed");
});

test("S9 dead battery at Lucknow: no plan meets 16:30, approving needs the acceptance tick", async ({
  page,
}) => {
  await startRun(page);
  await tap(page.getByTestId("preset-breakdown"));
  await customise(page);
  await choose(page, "breakdown-cause", /^Dead battery/);
  await choose(page, "breakdown-place", /^Lucknow · 15:00$/);
  await startDay(page);
  await expect(decision(page)).toHaveText("Decision needed at 15:00", {
    timeout: 60_000,
  });
  await expect(atRisk(page)).toContainText("dead battery");

  await tap(page.getByTestId("open-plans"));
  await expectStep(page, 4);
  await expect(page.getByTestId("none-on-time")).toContainText(
    "No plan meets 16:30",
  );
  await expect(page.locator("[data-option]").first()).toBeVisible();
  await expect(page.locator("[data-option][data-selected=true]")).toHaveCount(
    0,
  );
  await expect(page.getByTestId("first-choice-badge")).toHaveCount(0);
  await expect(page.getByTestId("approve-plan")).toBeDisabled();

  await tap(page.getByTestId("plan-row-wait"));
  await expect(page.getByTestId("accept-late")).toBeVisible();
  await expect(page.getByTestId("approve-plan")).toBeDisabled();
  await tap(page.getByTestId("accept-late"));
  await expect(page.getByTestId("approve-plan")).toBeEnabled();
  await tap(page.getByTestId("approve-plan"));
  await expectStep(page, 5);
  await expect(headline(page)).toHaveText("Completed with 1 missed deadline", {
    timeout: 60_000,
  });
  await expect(resultFor(page, HOSPITAL)).toContainText(
    "Delivered late (by 1 h 6 min)",
  );
  // Approved, but still late: the comparison says so plainly.
  await expect(
    page.getByTestId("compare-ORD-1").getByTestId("with-recovery"),
  ).toContainText("1 h 6 min late, missed 16:30");
});

test("S10 competing order: refused, fresh plans, nothing selected, approve disabled until a choice", async ({
  page,
}) => {
  await startRun(page);
  await startDay(page);
  await tap(page.getByTestId("open-plans"));
  await expect(page.locator("[data-option][data-selected=true]")).toHaveCount(
    1,
  );
  await tap(page.getByTestId("technical-details").locator(":scope > summary"));
  await tap(page.getByTestId("competing-order"));
  await tap(page.getByTestId("approve-plan"));

  await expect(page.getByTestId("approval-refused")).toContainText(
    "no longer possible",
  );
  await expect(page.getByTestId("choose-again")).toHaveText(
    "The options changed: choose again.",
  );
  await expect(page.locator("[data-option]").first()).toBeVisible();
  await expect(page.locator("[data-option][data-selected=true]")).toHaveCount(
    0,
  );
  await expect(page.getByTestId("approve-bar")).toContainText(
    "Pick an option to approve it.",
  );
  await expect(page.getByTestId("approve-plan")).toBeDisabled();
  await expectStep(page, 4);

  await tap(page.locator("[data-option]").first());
  await expect(page.locator("[data-option][data-selected=true]")).toHaveCount(
    1,
  );
  await approvePicked(page);
  await expectStep(page, 5);
});

test("S11 pause, then refresh: same step, still paused", async ({ page }) => {
  // Hold a running day, then refresh.
  await startRun(page);
  await tap(page.getByTestId("preset-clear"));
  await startDay(page);
  await tap(page.getByRole("button", { name: "Hold the clock" }));
  await expect(page.getByTestId("sim-clock")).not.toContainText("running");
  const held = await shownMinute(page);
  expect(held).toBeGreaterThan(0);
  expect(held).toBeLessThan(at("15:36"));
  await page.reload();
  await expectStep(page, 3);
  await expectClockHeld(page, held, 2_000);

  // On the decision step, with the options open, then refresh.
  await startRun(page);
  await startDay(page);
  await tap(page.getByTestId("open-plans"));
  await expect(page.locator("[data-option][data-selected=true]")).toHaveCount(
    1,
  );
  await page.reload();
  await expectStep(page, 4);
  await expect(page.locator("[data-option]").first()).toBeVisible();
  await expect(page.getByTestId("first-choice-badge")).toHaveText(
    "Cheapest plan that meets 16:30",
  );
  await expectClockHeld(page, 0, 2_000);
  expect(await serverMinute(page)).toBe(0);
});

/** A canned Open-Meteo answer: Agra–Etawah under 200 m from 05:00 to 09:00. */
async function cannedForecast(route: Route) {
  const url = new URL(route.request().url());
  const points = url.searchParams.get("latitude")!.split(",").length;
  const time: string[] = [];
  for (const day of ["2026-12-18", "2026-12-19"]) {
    for (let h = 0; h < 24; h++) {
      time.push(`${day}T${String(h).padStart(2, "0")}:00`);
    }
  }
  const body = Array.from({ length: points }, (_, i) => ({
    hourly: {
      time,
      visibility: time.map((t) => {
        const h = Number(t.slice(11, 13));
        return i === 0 && h >= 5 && h < 9 ? 120 : 20_000;
      }),
    },
  }));
  await route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify(body),
  });
}

test("S12 forecast at 09:00 and 15:00 IST: this morning, then tomorrow morning", async ({
  page,
}) => {
  await page.route("https://api.open-meteo.com/**", cannedForecast);
  // 09:00 IST on Friday 18 December 2026.
  await page.clock.setFixedTime(new Date("2026-12-18T03:30:00Z"));
  await startRun(page);
  await customise(page);
  const title = page.getByTestId("forecast-title");
  await expect(title).toHaveText("This morning's forecast");
  await expect(page.getByTestId("forecast")).toContainText(
    "Friday 18 December",
  );
  await tap(page.getByTestId("load-forecast"));
  await expect(page.getByTestId("forecast-read")).toHaveText(
    "Forecast for Friday 18 December, read at 09:00 IST.",
  );
  await expect(title).toHaveText("This morning's forecast");
  await expect(page.getByTestId("forecast-result")).toContainText(
    "road closed for 4 hours",
  );

  // 15:00 IST the same day: the morning is over, so tomorrow's is shown.
  await page.clock.setFixedTime(new Date("2026-12-18T09:30:00Z"));
  await page.reload();
  await expectStep(page, 2);
  await customise(page);
  await expect(title).toHaveText("Tomorrow morning's forecast");
  await expect(page.getByTestId("forecast")).toContainText(
    "Saturday 19 December",
  );
  await tap(page.getByTestId("load-forecast"));
  await expect(page.getByTestId("forecast-read")).toHaveText(
    "Forecast for Saturday 19 December, read at 15:00 IST.",
  );
  await expect(title).toHaveText("Tomorrow morning's forecast");
});
