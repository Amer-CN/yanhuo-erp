import { defineConfig } from 'vitest/config';

// Fixed-seed generated A/B workloads are isolated from regular perf/test.
export default defineConfig({
  test: {
    include: ['tests/perf/algorithm.perf.ts'],
    environment: 'node',
    setupFiles: ['tests/setup.ts'],
    fileParallelism: false,
    maxWorkers: 1
  }
});
