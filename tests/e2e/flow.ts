import { expect, type Locator, type Page } from "@playwright/test";
import { simMinuteAt } from "../../packages/engine/src/clock";
import type { Clock } from "../../packages/contracts/src/index";

/**
 * Steps shared by the browser tests: start a run, pick the day, and read the
 * simulated clock both on screen and from the API.
 */

const RUN_KEY = "frostroute.run.v1";
/** Where this page's API lives, read from its first POST /runs. */
const apiBases = new WeakMap<Page, string>();

/** Brings a control to the middle of the screen, clear of the pinned bars, and clicks it. */
export async function tap(target: Locator) {
  await target.evaluate((e) => e.scrollIntoView({ block: "center" }));
  await target.click();
}

export async function expectStep(page: Page, step: number, timeout = 30_000) {
  await expect(page.getByTestId("steps")).toHaveAttribute(
    "data-step",
    String(step),
    { timeout },
  );
}

/** Opens the app and starts a fresh run, on the weather step. */
export async function startRun(page: Page) {
  await page.goto("/");
  const created = page.waitForRequest(
    (r) => r.method() === "POST" && /\/runs$/.test(r.url()),
  );
  await page.getByTestId("start-run").click();
  apiBases.set(page, (await created).url().replace(/\/runs$/, ""));
  await expectStep(page, 2);
}

/** Opens "Customise the day" (closed by default). */
export async function customise(page: Page) {
  const fold = page.getByTestId("customise-day");
  if ((await fold.getAttribute("open")) === null) {
    await tap(page.getByTestId("customise"));
  }
  await expect(fold).toHaveAttribute("open", "");
}

/** Picks one choice of a row of segment buttons. */
export async function choose(page: Page, testId: string, name: RegExp) {
  await tap(page.getByTestId(testId).getByRole("button", { name }));
}

export async function startDay(page: Page) {
  await tap(page.getByTestId("start-day"));
  await expectStep(page, 3);
}

/** The whole minute the page's clock shows (0 is 05:00). */
export async function shownMinute(page: Page): Promise<number> {
  return Number(
    await page.getByTestId("sim-clock").getAttribute("data-minute"),
  );
}

/** The minute the server's clock reads now, from GET /runs/{id}. */
export async function serverMinute(page: Page): Promise<number> {
  const saved = await page.evaluate(
    (key) => JSON.parse(localStorage.getItem(key) ?? "null"),
    RUN_KEY,
  );
  const base = apiBases.get(page) ?? new URL(page.url()).origin;
  const response = await page.request.get(`${base}/runs/${saved.runId}`, {
    headers: { "x-run-token": saved.token },
  });
  expect(response.status()).toBe(200);
  const run = (await response.json()) as { clock: Clock; serverTime: string };
  return Math.floor(simMinuteAt(run.clock, Date.parse(run.serverTime)));
}

/** Both clocks read this minute, and still do after `ms` of real time. */
export async function expectClockHeld(page: Page, minute: number, ms: number) {
  await expect.poll(() => shownMinute(page), { timeout: 10_000 }).toBe(minute);
  expect(await serverMinute(page)).toBe(minute);
  await page.waitForTimeout(ms);
  expect(await shownMinute(page)).toBe(minute);
  expect(await serverMinute(page)).toBe(minute);
  await expect(page.getByTestId("sim-clock")).not.toContainText("running");
}

/** "HH:MM" to the run's minute (the day starts at 05:00). */
export const at = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return (((h! - 5 + 24) % 24) * 60 + m!) % 1440;
};

/** The day's result line for one customer. */
export const resultFor = (page: Page, customer: string) =>
  page.locator("[data-testid^=result-]", { hasText: customer });

/** Approves the picked plan, ticking the late-acceptance box when it is asked for. */
export async function approvePicked(page: Page) {
  const late = page.getByTestId("accept-late");
  if (await late.isVisible()) {
    await expect(page.getByTestId("approve-plan")).toBeDisabled();
    await tap(late);
  }
  await expect(page.getByTestId("approve-plan")).toBeEnabled();
  await tap(page.getByTestId("approve-plan"));
}
