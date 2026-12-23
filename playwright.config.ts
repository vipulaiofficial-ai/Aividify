import { defineConfig, devices } from "@playwright/test";
import { loadEnvFile } from "node:process";

loadEnvFile(".env.local");
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "")) throw new Error("Tests change data. Point .env.local at a local Supabase first.");
const mock = "http://127.0.0.1:4555";
const PORT = 3100;

// Runs the built app against a local Supabase and stand-in providers. Never point this at production.
export default defineConfig({
  testDir: "tests/e2e",
  outputDir: "test-results",
  timeout: 90_000,
  expect: { timeout: 15_000 },
  workers: 2,
  reporter: "list",
  use: { baseURL: `http://localhost:${PORT}`, channel: process.env.PLAYWRIGHT_CHANNEL ?? "chrome", screenshot: "only-on-failure", launchOptions: { args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] } },
  projects: [
    { name: "setup", testMatch: "setup.ts" },
    { name: "desktop", testIgnore: ["setup.ts", "mobile.spec.ts"], dependencies: ["setup"], use: { ...devices["Desktop Chrome"], channel: "chrome", viewport: { width: 1440, height: 900 } } },
    { name: "mobile", testMatch: "mobile.spec.ts", dependencies: ["setup"], use: { ...devices["Pixel 7"], channel: "chrome" } },
  ],
  webServer: [
    { command: "npx tsx tests/support/mock-provider.ts", port: 4555, reuseExistingServer: true },
    {
      command: `npx next start -p ${PORT}`, port: PORT, reuseExistingServer: true, stdout: "ignore",
      env: { APP_URL: `http://localhost:${PORT}`, FAL_BASE_URL: `${mock}/fal`, FAL_JWKS_URL: `${mock}/fal/jwks`, REPLICATE_BASE_URL: `${mock}/replicate`, RUNWAY_BASE_URL: `${mock}/runway`, AIVIDIFY_ENGINE_LOCAL_ORIGIN: mock },
    },
  ],
});
