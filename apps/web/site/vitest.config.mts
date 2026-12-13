import { defineConfig } from 'vitest/config';

export default defineConfig({
  root: import.meta.dirname,
  resolve: { tsconfigPaths: true },
  test: {
    name: 'web-site',
    environment: 'jsdom',
    watch: false,
    include: ['src/**/*.spec.ts'],
  },
});
