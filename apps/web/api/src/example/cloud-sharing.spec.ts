import { expect, it } from 'vitest';

import { cloudWorkspaceUrl } from './cloud-sharing';

const tenantId = '11111111-1111-4111-8111-111111111111';
const scopeId = '22222222-2222-4222-8222-222222222222';

it.each([
  ['https://stack.example.test', true, 'es', '/app/es'],
  ['https://app.stack.example.test', false, 'en', '/en'],
] as const)('uses the configured app mount for a Cloud email link on %s', (origin, single, locale, base) => {
  expect(cloudWorkspaceUrl(origin, single, locale, { tenantId, scopeId }).href).toBe(
    `${origin}${base}/db-example/cloud/${tenantId}/${scopeId}`,
  );
});
