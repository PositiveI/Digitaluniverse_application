import { defineConfig } from 'vitest/config';

// Unit tests of the usage-figures job (E02, Story 3.2): fixtures with invented IDs and coordinates only.
export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
  },
});
