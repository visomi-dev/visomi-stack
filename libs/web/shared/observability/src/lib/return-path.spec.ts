import { expect, it } from 'vitest';

import { isMountedVaultPath, legacyVaultPath } from './application-paths';
import { safeReturnTo } from './return-path';

it('preserves notifications as a vault return path in both domain modes', () => {
  expect(safeReturnTo('/es/notifications', '/es/')).toBe('/notifications');
  expect(safeReturnTo('/notifications/', '/app/es/', true)).toBe('/vault/notifications');
  expect(safeReturnTo('/app/es/vault/notifications', '/app/es/', true)).toBe('/vault/notifications');
  expect(legacyVaultPath('/notifications', new URLSearchParams())).toBe(true);
  expect(isMountedVaultPath('/app/es/vault/notifications')).toBe(true);
});

it.each(['/notifications?token=synthetic', '/notifications#synthetic', '/notifications/other'])(
  'rejects extra data on the notifications return path %s',
  (path) => {
    expect(safeReturnTo(path, '/es/')).toBeNull();
    expect(safeReturnTo(`/vault${path}`, '/app/es/', true)).toBeNull();
  },
);
