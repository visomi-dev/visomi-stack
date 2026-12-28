import angular from '../../../libs/web/frontend/angular/eslint.config.mjs';
import { moduleBoundaryOptions } from '../../../eslint.config.mjs';

export default [
  ...angular,
  {
    files: ['**/app.routes.ts'],
    rules: {
      '@nx/enforce-module-boundaries': [
        'error',
        {
          ...moduleBoundaryOptions,
          // The joined entry point consumes only the two lazy route exports.
          allow: [...moduleBoundaryOptions.allow, '^@visomi-stack/web-(auth|vault)/routes$'],
        },
      ],
    },
  },
];
