import { expect, test, vi } from 'vitest';

import { coverageErrors } from './impact';
import * as impactMap from './map';

const file = vi.hoisted(() => 'apps/web/app-e2e/auth/cross-feature.auth.spec.ts');
const allowed = vi.hoisted(() => ['@sign-in', '@sign-up', '@pwd-auth', '@session']);

vi.mock('./map', async (importOriginal) => {
  const map = await importOriginal<typeof impactMap>();

  return { ...map, crossFeatureSpecs: { [file]: allowed } };
});

test('accepts only the reviewed additional tags for a cross-feature file', () => {
  const suite = impactMap.suites[2];
  const browsers = ['auth-chromium'];
  const spec = { file, line: 1, tags: allowed, browsers };

  expect(coverageErrors([file], [{ suite, browsers, specs: [spec] }])).toEqual([]);
  expect(coverageErrors([file], [{ suite, browsers, specs: [{ ...spec, tags: [...allowed, '@cloud'] }] }])).toEqual([
    `${file} has more than 3 area tags outside its allowlist (@cloud, @pwd-auth, @session, @sign-in, @sign-up)`,
  ]);
});
