import { expect, test, type Page } from "@playwright/test";

/**
 * The demo from a visitor's side, in a real browser: start a run, add winter
 * trouble, see what goes late, compare priced fixes, have a stale plan
 * refused after another order takes its stock, approve a fresh one and watch
 * it delivered. And a truck breakdown, recovered by a relief truck.
 */

async function startRun(page: Page) {
  await page.goto("/");
  await page.getByTestId("start-run").click();
  await expect(page.getByTestId("steps")).toHaveAttribute("data-step", "2");
}

async function watchDelivered(page: Page) {
  await expect(page.getByTestId("track-banner")).toBeVisible();
  const ff = page.getByTestId("fast-forward");
  if (await ff.isVisible()) await ff.click();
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
  // Agra–Etawah is closed by fog for 6 hours by default.
  await expect(page.getByTestId("belt-FOG-AGE")).toHaveAttribute(
    "data-picked",
    "true",
  );
  await page.getByTestId("start-day").click();
  await expect(page.getByTestId("at-risk")).toContainText("late");
  await expect(page.getByTestId("kpis")).toContainText("Cartons at risk");

  await page.getByTestId("open-plans").click();
  await expect(page.getByTestId("clock-paused")).toBeVisible();
  const first = page.locator("[data-option][data-selected=true]");
  await expect(first).toContainText("Meets the deadline");
  // Every price shows how it is worked out.
  await expect(page.getByTestId("cost-breakdown")).toContainText(
    "Published figure",
  );

  // Another order takes the stock the plan needs: approving it is refused.
  // The bottom bar stays on screen: bring each control to the middle first.
  const tap = async (testId: string, inner?: string) => {
    const el = inner
      ? page.getByTestId(testId).locator(inner)
      : page.getByTestId(testId);
    await el.evaluate((e) => e.scrollIntoView({ block: "center" }));
    await el.click();
  };
  await tap("technical-details", ":scope > summary");
  await tap("competing-order");
  await page.getByTestId("approve-plan").click();
  await expect(page.getByTestId("approval-refused")).toContainText(
    "no longer possible",
  );

  // Approve the fresh first choice and watch it happen.
  await page.getByTestId("approve-plan").click();
  await expect(page.getByTestId("steps")).toHaveAttribute("data-step", "5");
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
  await page.getByTestId("belt-FOG-AGE").locator("label").click();
  await page.getByTestId("breakdown").locator("label").click();
  await page
    .getByTestId("breakdown-place")
    .getByRole("button", { name: /Jewar/ })
    .click();
  await page.getByTestId("start-day").click();
  await expect(page.getByTestId("at-risk")).toContainText(
    "broke down at Jewar",
  );

  await page.getByTestId("open-plans").click();
  const more = page.locator("details", { hasText: "more option" });
  if (await more.count()) await more.locator("summary").click();
  await page.getByTestId("plan-row-rescue").first().click();
  await expect(page.getByTestId("plan-stops")).toContainText("sets off empty");
  await page.getByTestId("approve-plan").click();
  await expect(page.getByTestId("next-steps")).toContainText(
    "moved across by hand",
  );
  await watchDelivered(page);
});
