import { defineConfig } from "@playwright/test";

try { process.loadEnvFile(".env.local"); } catch { /* optional */ }
const db = process.env.TEST_DATABASE_URL;
if (!db) throw new Error("e2e needs TEST_DATABASE_URL (the Neon test branch): signing up creates real rows, never run it against production.");
const PORT = 3123;

// Runs against the local PRODUCTION build (`pnpm build` first, or use `pnpm e2e`), on the test database and with the rule-based mock model.
export default defineConfig({
  testDir: "e2e",
  timeout: 90_000,
  retries: 0,
  workers: 1,
  reporter: [["list"]],
  use: { baseURL: `http://localhost:${PORT}`, trace: "retain-on-failure", screenshot: "only-on-failure", viewport: { width: 1100, height: 900 } },
  projects: [{ name: "desktop", use: { browserName: "chromium" } }, { name: "mobile", use: { browserName: "chromium", viewport: { width: 390, height: 800 } } }],
  webServer: {
    command: `pnpm exec next start -p ${PORT}`,
    url: `http://localhost:${PORT}/api/health`,
    reuseExistingServer: false,
    timeout: 60_000,
    env: { DATABASE_URL: db, LLM_PROVIDER: "mock", E2E_MOCK_LLM: "1", STATUS_STEPS: "", SIM_SPEED: "1" },
  },
});
