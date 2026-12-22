import { defineConfig } from 'rolldown';

export default defineConfig({
  input: { index: 'src/index.ts', main: 'src/main.ts' },
  platform: 'node',
  tsconfig: 'tsconfig.lib.json',
  external: ['zod', 'typescript'],
  output: {
    dir: '../../../dist/libs/tooling/nx-stack',
    cleanDir: true,
    format: 'es',
    entryFileNames: '[name].mjs',
    chunkFileNames: 'chunks/[name]-[hash].mjs',
  },
});
