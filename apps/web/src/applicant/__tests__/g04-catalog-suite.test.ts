/**
 * Bridge test suite inside apps/web/src/applicant/__tests__/ so `pnpm test`
 * (using G00's vitest.config.ts include globs) automatically runs full G04
 * catalog verification alongside existing AF tests.
 */
import "../../catalog/__tests__/catalog-search-and-scenarios.test.ts";
import "../../catalog/__tests__/catalog-offline-workspace-ui.test.ts";
