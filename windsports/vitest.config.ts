import { defineConfig } from 'vitest/config';

// Unit tests of windsports-ingest and the operator scripts (E06, Story 6.1): fake AWS clients and
// fixtures with invented IDs and coordinates only; no test calls AWS.
export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
  },
});
