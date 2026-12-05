import { test as base } from '@playwright/test';

import type * as coverageFixture from './fixture';

// Playwright registers fixtures synchronously when loading a spec.
export const test: typeof base = process.env['E2E_COVERAGE_DIR']
  ? (require('./fixture') as typeof coverageFixture).test
  : base;
