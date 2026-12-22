import { defineConfig, devices } from "@playwright/test";

// Target comes from the environment. When APP_ORIGIN / A2AFORM_BASE_URL is unset,
// specs fail with an explicit NOT_RUN message instead of being skipped.
const baseURL = process.env.A2AFORM_BASE_URL || process.env.APP_ORIGIN || "http://127.0.0.1:0";

export default defineConfig({
  testDir: "./specs",
  fullyParallel: false,
  forbidOnly: true,
  retries: 0,
  reporter: [["list"], ["./reporters/af-reporter.ts", { outFile: process.env.AF_REPORT || "test-results/af-report.json" }]],
  outputDir: "test-results",
  use: {
    baseURL,
    trace: "retain-on-failure",
    locale: "zh-CN",
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "webkit", use: { ...devices["Desktop Safari"] } },
    { name: "mobile-chromium", use: { ...devices["Pixel 7"] } },
    { name: "mobile-webkit", use: { ...devices["iPhone 13"] } },
  ],
});
