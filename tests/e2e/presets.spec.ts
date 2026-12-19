import { expect, test, type Page } from "@playwright/test";
import {
  approvePicked,
  at,
  expectClockHeld,
  expectStep,
  resultFor,
  startDay,
  startRun,
  tap,
} from "./flow";

/**
 * The two ready-made days that show recovery after the truck has left:
 * fog ahead of a moving truck (S13), and a handover to a passing truck on
 * the handover network (S14).
 */

const HOSPITAL = "Lucknow city hospital";
const decision = (page: Page) => page.getByTestId("decision-banner");
const headline = (page: Page) =>
  page.getByTestId("day-headline").filter({ visible: true });
/** The fixture each new run asks for, in order. */
function runsCreated(page: Page): string[] {
  const fixtures: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && /\/runs$/.test(r.url())) {
      fixtures.push(
        (JSON.parse(r.postData() ?? "{}") as { fixture: string }).fixture,
      );
    }
  });
  return fixtures;
}

test("S13 fog ahead of a moving truck: plays to 11:00, waiting is 2 h 34 min late, an on-time plan first", async ({
  page,
}) => {
  await startRun(page);
  const card = page.getByTestId("preset-moving");
  await expect(card).toContainText("Fog ahead of a moving truck");
  await expect(card).toContainText("Truck 1 is already on the road");
  await expect(card).toContainText("from 11:00 to 15:00");
  await tap(card);
  await expect(card).toHaveAttribute("data-picked", "true");
  await expect(page.getByTestId("weather-summary")).toContainText(
    "closed by fog from 11:00 until 15:00",
  );
  await startDay(page);

  // The clock runs from 05:00 and stops when the road closes, with the
  // truck already past Agra.
  await expect(decision(page)).toHaveText("Decision needed at 11:00", {
    timeout: 60_000,
  });
  await expectClockHeld(page, at("11:00"), 2_000);
  await expect(page.getByTestId("minutes-late")).toHaveText("2 h 34 min late");
  await expect(page.getByTestId("situation")).toContainText(
    "They now arrive at 19:04",
  );

  await tap(page.getByTestId("open-plans"));
  await expectStep(page, 4);
  const first = page.locator("[data-option][data-selected=true]");
  await expect(first).toHaveCount(1);
  await expect(first.getByTestId("first-choice-badge")).toHaveText(
    "Cheapest plan that meets 16:30",
  );
  await expect(first).toContainText("Kanpur DC supplies");
  await expect(first).toContainText("Meets the deadline");
  await expect(first.getByTestId("plan-extra-cost")).toHaveText("₹25,835");
  // Plans start where the truck is: waiting happens at the Etawah hub.
  await expect(page.getByTestId("plan-row-wait")).toContainText(
    "Wait at Etawah transfer hub",
  );
});

test("S14 a passing truck can help: its own run, the handover first, delivered on time", async ({
  page,
}) => {
  const fixtures = runsCreated(page);
  await startRun(page);
  const card = page.getByTestId("preset-handover");
  await expect(card).toContainText("A passing truck can help");
  await expect(card).toContainText(
    "has an engine failure at Etawah transfer hub at 07:29",
  );
  await expect(card).toContainText("Truck 4 passes there at 07:59");
  // Its trucks run another plan than the other days: the card says so.
  await expect(card).toContainText("On another plan for the day");
  await expect(card).toContainText(
    "Truck 4 leaves Agra warehouse at 05:30 for Kanpur DC",
  );
  await tap(card);
  await startDay(page);
  // The day runs on its own copy of the network.
  expect(fixtures).toEqual(["winter-corridor", "winter-corridor-handover"]);

  await expect(decision(page)).toHaveText("Decision needed at 07:29", {
    timeout: 60_000,
  });
  await expect(page.getByTestId("minutes-late")).toHaveText("3 h 3 min late");

  // Back to the weather step before deciding: another day returns to the
  // default network.
  await page.goto("/#/scenario");
  await expectStep(page, 2);
  await expect(page.getByTestId("preset-handover")).toHaveAttribute(
    "data-picked",
    "true",
  );
  // Changed by hand, the day is a custom day on the default network.
  await tap(page.getByTestId("customise"));
  await tap(page.getByTestId("rule-speed-limit"));
  await expect(page.getByTestId("custom-day")).toBeVisible();
  await startDay(page);
  expect(fixtures).toEqual([
    "winter-corridor",
    "winter-corridor-handover",
    "winter-corridor",
  ]);

  await page.goto("/#/scenario");
  await expectStep(page, 2);
  await tap(page.getByTestId("preset-fog"));
  await startDay(page);
  // Already on the default network: the same run, started afresh.
  expect(fixtures).toHaveLength(3);
  await expect(decision(page)).toHaveText("Decision needed at 05:00");

  // And the handover day again, this time to the end.
  await page.goto("/#/scenario");
  await expectStep(page, 2);
  await tap(page.getByTestId("preset-handover"));
  await startDay(page);
  expect(fixtures.at(-1)).toBe("winter-corridor-handover");
  await expect(decision(page)).toHaveText("Decision needed at 07:29", {
    timeout: 60_000,
  });

  await tap(page.getByTestId("open-plans"));
  await expectStep(page, 4);
  const first = page.locator("[data-option][data-selected=true]");
  await expect(first).toHaveCount(1);
  await expect(first).toHaveAttribute("data-option", /^pickup:/);
  await expect(first.getByTestId("first-choice-badge")).toHaveText(
    "Cheapest plan that meets 16:30",
  );
  await expect(first).toContainText(
    "Truck 4 collects the load at Etawah transfer hub",
  );
  await expect(first.getByTestId("plan-extra-cost")).toHaveText("₹5,491");

  await approvePicked(page);
  await expectStep(page, 5);
  await expect(headline(page)).toHaveText("All deliveries on time", {
    timeout: 60_000,
  });
  const hospital = resultFor(page, HOSPITAL);
  await expect(hospital).toContainText("Delivered on time");
  await expect(hospital).toContainText(
    /With the approved plan\s*14:03\s*met 16:30/,
  );
  await expect(hospital).toContainText("₹5,491");
});
