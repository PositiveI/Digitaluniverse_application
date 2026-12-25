// Synthesising the whole app bundles seven Lambdas per stage (orders, admin, products, seed, usage figures,
// Story 2.4) in each test file's beforeAll; with test files in parallel that takes longer than 10 s.
import { defineConfig } from 'vitest/config';

export default defineConfig({ test: { hookTimeout: 180_000 } });
