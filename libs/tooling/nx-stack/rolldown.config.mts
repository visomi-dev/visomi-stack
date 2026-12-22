import { defineConfig } from 'rolldown';

export default defineConfig({
  input: { index: 'src/index.ts', main: 'src/main.ts', eslint: 'src/eslint/index.mjs' },
  platform: 'node',
  tsconfig: 'tsconfig.lib.json',
  external: ['typescript', 'yaml', 'zod'],
  output: {
    dir: '../../../dist/libs/tooling/nx-stack',
    cleanDir: true,
    format: 'es',
    entryFileNames: '[name].mjs',
    chunkFileNames: 'chunks/[name].mjs',
  },
});
