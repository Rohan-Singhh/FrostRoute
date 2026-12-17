import { configDefaults, defineConfig } from "vitest/config";

// Browser tests under tests/e2e run with Playwright (npm run e2e), not Vitest.
export default defineConfig({
  test: { exclude: [...configDefaults.exclude, "tests/e2e/**"] },
});
