import type { ActivatedRouteSnapshot, RouterStateSnapshot } from '@angular/router';
import { expect, it, vi } from 'vitest';

import { confirmVaultExit } from './vault-exit';

it('allows an incomplete activation and only checks drafts when leaving the vault', () => {
  const current = { url: '/vault' } as RouterStateSnapshot;
  const route = {} as ActivatedRouteSnapshot;
  const account = { url: '/account' } as RouterStateSnapshot;
  const canLeave = vi.fn(() => false);

  expect(confirmVaultExit(null, route, current, account)).toBe(true);
  expect(confirmVaultExit({ canLeave }, route, current, { url: '/vault/security' } as RouterStateSnapshot)).toBe(true);
  expect(confirmVaultExit({ canLeave }, route, current, { url: '/vault/notifications' } as RouterStateSnapshot)).toBe(
    true,
  );

  expect(canLeave).not.toHaveBeenCalled();
  expect(confirmVaultExit({ canLeave }, route, current, account)).toBe(false);
  expect(canLeave).toHaveBeenCalledOnce();
});
