import { defineConfig, devices } from "@playwright/test";

const frontendPort = Number(process.env.E2E_FRONTEND_PORT || 3000);
const backendPort = Number(process.env.E2E_PORT || 5000);
const frontendBase = `http://localhost:${frontendPort}`;
const backendBase = `http://localhost:${backendPort}`;
const useProductionBuild = process.env.E2E_USE_PRODUCTION_BUILD === "1";

export default defineConfig({
  testDir: "../tests/e2e",
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  reporter: process.env.CI
    ? [["line"], ["json", { outputFile: "playwright-report/results.json" }]]
    : [["list"]],
  timeout: 60_000,
  expect: {
    timeout: 15_000,
  },
  use: {
    baseURL: frontendBase,
    trace: "on-first-retry",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  webServer: [
    {
      command: "node scripts/e2eServer.js",
      cwd: "../backend",
      url: `${backendBase}/`,
      reuseExistingServer: !process.env.CI,
      timeout: 180_000,
      env: {
        E2E_PORT: String(backendPort),
        PORT: String(backendPort),
        CORS_ORIGIN: frontendBase,
        AUTH_LOGIN_ATTEMPT_LIMIT_MAX_PER_EMAIL: "10000",
        AUTH_LOGIN_ATTEMPT_LIMIT_MAX_PER_IP: "10000",
      },
    },
    {
      command: useProductionBuild
        ? `npx next start -p ${frontendPort}`
        : `npx next dev -p ${frontendPort}`,
      url: frontendBase,
      reuseExistingServer: !process.env.CI,
      timeout: 180_000,
      env: {
        NEXT_PUBLIC_API_BASE: backendBase,
        PORT: String(frontendPort),
        ...(useProductionBuild ? {} : { NEXT_DIST_DIR: ".next-e2e" }),
      },
    },
  ],
});
