import { expect, test, type Page } from "@playwright/test";
import { approvePicked, expectStep, startDay, startRun, tap } from "./flow";

/**
 * The demo from a visitor's side, in a real browser: start a run, add winter
 * trouble, see what goes late, compare priced fixes, have a stale plan
 * refused after another order takes its stock, approve a fresh one and watch
 * it delivered. And a truck breakdown, recovered by a relief truck.
 */

/** After Approve the clock plays on by itself until the delivery is in. */
async function watchDelivered(page: Page) {
  await expect(page.getByTestId("track-banner")).toBeVisible();
  await expect(page.getByTestId("track-banner")).toHaveAttribute(
    "data-delivered",
    "true",
    { timeout: 120_000 },
  );
}

test("fog, compare, a refused stale plan, approve and watch it delivered", async ({
  page,
}) => {
  await startRun(page);
  // The day opens on the fog preset: Agra–Etawah closed by fog for 6 hours.
  await expect(page.getByTestId("preset-fog")).toHaveAttribute(
    "data-picked",
    "true",
  );
  await expect(page.getByTestId("belt-FOG-AGE")).toHaveAttribute(
    "data-picked",
    "true",
  );
  await startDay(page);
  await expect(page.getByTestId("at-risk")).toContainText("late");
  await expect(page.getByTestId("kpis")).toContainText("Cartons at risk");

  await tap(page.getByTestId("open-plans"));
  await expect(page.getByTestId("clock-paused")).toBeVisible();
  const first = page.locator("[data-option][data-selected=true]");
  await expect(first).toContainText("Meets the deadline");
  // Every price shows how it is worked out.
  await expect(page.getByTestId("cost-breakdown")).toContainText(
    "Published figure",
  );

  // Another order takes the stock the plan needs: approving it is refused.
  await tap(page.getByTestId("technical-details").locator(":scope > summary"));
  await tap(page.getByTestId("competing-order"));
  await tap(page.getByTestId("approve-plan"));
  await expect(page.getByTestId("approval-refused")).toContainText(
    "no longer possible",
  );

  // Fresh plans, nothing chosen: pick one (every fresh plan may be late, so
  // accept the missed deadline when asked), approve it and watch it happen.
  await expect(page.locator("[data-option][data-selected=true]")).toHaveCount(
    0,
  );
  await tap(page.locator("[data-option]").first());
  await approvePicked(page);
  await expectStep(page, 5);
  await expect(page.getByTestId("next-steps")).toContainText("You approved");
  await watchDelivered(page);

  // A refresh reopens the same run.
  await page.reload();
  await expect(page.getByTestId("track-banner")).toHaveAttribute(
    "data-delivered",
    "true",
  );
});

test("a breakdown recovered by a relief truck", async ({ page }) => {
  await startRun(page);
  await tap(page.getByTestId("preset-breakdown"));
  await expect(page.getByTestId("weather-summary")).toContainText(
    "Truck 1: tyre burst at Jewar",
  );
  await startDay(page);
  // The clock plays to the breakdown and stops there for the decision.
  await expect(page.getByTestId("decision-banner")).toHaveText(
    "Decision needed at 06:33",
  );
  await expect(page.getByTestId("at-risk")).toContainText(
    "Truck 1 stopped at Jewar: tyre burst",
  );

  await tap(page.getByTestId("open-plans"));
  const more = page.locator("details", { hasText: "more option" });
  if (await more.count()) await tap(more.locator("summary"));
  await tap(page.getByTestId("plan-row-rescue").first());
  await expect(page.getByTestId("plan-stops")).toContainText("sets off empty");
  // The relief truck arrives after 16:30: approving it needs the tick.
  await approvePicked(page);
  await expectStep(page, 5);
  await expect(page.getByTestId("next-steps")).toContainText(
    "moved across by hand",
  );
  await watchDelivered(page);
});
