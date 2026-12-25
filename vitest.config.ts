import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: [
      "packages/contracts/src/**/*.test.ts",
      "apps/web/src/i18n/**/*.test.ts",
      "apps/web/src/applicant/**/*.test.ts",
      "apps/web/src/catalog/**/*.test.ts",
    ],
    exclude: ["**/node_modules/**", "**/dist/**", "**/.wrangler/**"],
  },
});
