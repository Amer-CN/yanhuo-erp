import { defineConfig } from 'vitest/config';

// Explicit offline input only; excluded from both pnpm test and pnpm perf.
export default defineConfig({
  test: {
    include: ['tests/perf/input.bench.ts'],
    environment: 'node',
    setupFiles: ['tests/setup.ts'],
    fileParallelism: false,
    maxWorkers: 1
  }
});
