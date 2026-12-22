import { defineConfig } from 'vitest/config';

export default defineConfig({
  root: import.meta.dirname,
  cacheDir: '../../../node_modules/.vite/libs/tooling/nx-stack',
  test: {
    name: 'nx-stack',
    maxWorkers: 2,
    watch: false,
    globals: true,
    environment: 'node',
    coverage: {
      enabled: true,
      reportsDirectory: '../../../coverage/libs/tooling/nx-stack',
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.spec.ts'],
      reporter: ['text', 'json', 'json-summary', 'html', 'lcov'],
      thresholds: { statements: 100, branches: 99, functions: 100, lines: 100 },
    },
  },
});
