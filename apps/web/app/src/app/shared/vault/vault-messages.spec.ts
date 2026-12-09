import { HttpErrorResponse } from '@angular/common/http';
import { CryptoContractError } from '@visomi-stack/shared-db';

import { vaultMessage, vaultWorkspaceNotice } from './vault-messages';

it('directs an older Vault workspace back to setup', () => {
  const error = new HttpErrorResponse({ status: 409, error: { error: 'policy_migration_required' } });

  expect(vaultWorkspaceNotice(error, true, false)).toContain('Return to the Vault example to set up a new vault.');
});

it.each([
  { error: new CryptoContractError('key-invalid'), state: 'corrupt' },
  { error: new CryptoContractError('quota-exceeded'), state: 'quota' },
  { error: new DOMException('Synthetic private diagnostic', 'InvalidStateError'), state: 'unavailable' },
])('shows the $state notice for $error.name', ({ error, state }) => {
  const notice = vaultWorkspaceNotice(error, false, false);

  expect(notice).toBe(vaultMessage(state));
  expect(notice).not.toContain(error.message);
});
