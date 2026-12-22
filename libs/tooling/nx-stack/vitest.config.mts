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
    projects: [
      { extends: true, test: { name: 'nx-stack', include: ['src/**/*.spec.ts'] } },
      {
        extends: true,
        test: {
          name: 'nx-stack-eslint',
          include: ['src/eslint/**/*.spec.mjs'],
          // Match the previous node --test default of no per-test timeout.
          testTimeout: 0,
          // ESLint imports flat config natively. Map V8 coverage against that same source.
          experimental: { viteModuleRunner: false },
        },
      },
    ],
    coverage: {
      enabled: true,
      reportsDirectory: '../../../coverage/libs/tooling/nx-stack',
      provider: 'v8',
      include: ['src/**/*.{ts,mjs}'],
      exclude: ['src/**/*.spec.{ts,mjs}'],
      reporter: ['text', 'json', 'json-summary', 'html', 'lcov'],
      thresholds: { statements: 100, branches: 99, functions: 100, lines: 100 },
    },
  },
});
