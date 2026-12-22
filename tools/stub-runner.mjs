#!/usr/bin/env node
/**
 * Explicit fail-loud stub for G08-owned verification commands until G08 delivers real suites.
 * Per docs/delivery/testing.md, missing or unimplemented scripts MUST fail loudly (never fake pass).
 */
const [, , commandName = "unknown", owner = "G08"] = process.argv;

console.error(
  `[NOT_IMPLEMENTED] pnpm ${commandName} is not yet implemented (owned by lane ${owner}).`,
);
console.error(
  "Refusing to fake-pass. Implement the real test/smoke harness in lane G08 and wire package.json.",
);
process.exit(1);
