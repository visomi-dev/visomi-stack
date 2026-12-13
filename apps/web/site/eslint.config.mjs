import { configs } from 'eslint-plugin-astro';

import baseConfig, { moduleBoundaryOptions } from '../../../eslint.config.mjs';

export default [
  { ignores: ['**/.astro/**'] },
  ...baseConfig,
  ...configs.recommended,
  {
    files: [
      'src/env.d.ts',
      'src/blog/blog-{database,posts}.ts',
      'src/blog/*.integration.spec.ts',
      'e2e/support/blog.ts',
    ],
    rules: {
      // The Astro server queries PostgreSQL. Browser modules still use the frontend boundary.
      '@nx/enforce-module-boundaries': [
        'error',
        {
          ...moduleBoundaryOptions,
          allow: [...moduleBoundaryOptions.allow, '^@visomi-stack/(backend-db|dev-testing)(/.*)?$'],
        },
      ],
    },
  },
];
