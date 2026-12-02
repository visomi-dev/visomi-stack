import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { syntheticHybridPolicy } from '@visomi-stack/shared-db';

import { Session } from '../../auth/session/session';
import { DatabaseHttp } from '../../shared/db/http';
import { UnlockCapabilities } from '../../shared/vault/unlock-capabilities';
import { ExamplePrivateResource } from '../example-private-resource';
import { ExampleVaultProfile } from '../example-vault-profile';
import { ExampleVaultWorkspaces } from '../example-vault-workspaces';
import { ExampleWorkspace } from '../example-workspace';

import { DatabaseExample } from './example';
import { VaultExampleNavigation } from './vault/vault-example-navigation';

it('switches vault setup methods and moves focus to the active control', async () => {
  const recoveryDownload = signal('');
  const target = {
    tenantId: '11111111-1111-4111-8111-111111111111',
    scopeId: '22222222-2222-4222-8222-222222222222',
    objectId: '33333333-3333-4333-8333-333333333333',
  };

  TestBed.configureTestingModule({
    providers: [
      provideRouter([
        {
          path: 'db-example/vault',
          component: DatabaseExample,
          data: { backedSample: true },
        },
      ]),
      {
        provide: Session,
        useValue: { user: () => ({ id: target.tenantId }), full: () => true, operationVersion: () => 0 },
      },
      { provide: UnlockCapabilities, useValue: { prf: () => 'available' } },
      {
        provide: DatabaseHttp,
        useValue: {
          vault: async () => ({
            policy: syntheticHybridPolicy,
            origin: document.location.origin,
            rpId: document.location.hostname,
            objectBackups: true,
          }),
        },
      },
      {
        provide: ExampleVaultWorkspaces,
        useValue: {
          deleting: signal(null),
          reset: vi.fn(),
          verifiedEnrollment: async () => undefined,
          enrollment: async () => ({ phase: 'empty' }),
        },
      },
      {
        provide: ExamplePrivateResource,
        useValue: {
          recovery: { pin: signal(''), recoveryDownload, downloaded: () => false },
          vault: { release: vi.fn(), localLatestBinding: async () => undefined },
          membership: () => null,
          ready: () => false,
          verifiedCursor: () => null,
          close: vi.fn(),
        },
      },
    ],
  }).overrideComponent(DatabaseExample, {
    add: { providers: [ExampleWorkspace, ExampleVaultProfile, VaultExampleNavigation] },
  });

  const harness = await RouterTestingHarness.create();
  const { workspace } = await harness.navigateByUrl(
    `/db-example/vault?${new URLSearchParams(target)}`,
    DatabaseExample,
  );
  const host = harness.routeNativeElement!;

  await vi.waitFor(() => expect(workspace.canInitialize() && !workspace.busy()).toBe(true));

  const card = host.querySelector('[aria-labelledby="vault-setup-heading"]')!;
  const button = (label: string) =>
    [...card.querySelectorAll('button')].find((candidate) => candidate.textContent.trim() === label)!;
  const warning = () => card.querySelector('#vault-pin-warning');

  expect(card.firstElementChild?.textContent).toBe('Step 1 of 3');
  expect(card.querySelector('h2')?.textContent?.trim()).toBe('Choose an unlock method');
  expect(card.querySelector('[appUI="card"]')).toBeNull();
  expect(warning()).toBeNull();

  const usePin = button('Use a PIN instead');

  usePin.focus();
  usePin.click();

  await harness.fixture.whenStable();

  expect(workspace.pinSetupSelected()).toBe(true);
  expect(host.ownerDocument.activeElement).toBe(card.querySelector('#vault-pin'));
  expect(card.querySelector('h2')?.textContent?.trim()).toBe('Set up a PIN');
  expect(warning()?.textContent?.trim().replaceAll(/\s+/g, ' ')).toBe(
    'Anyone with a copy of your encrypted data can try every PIN offline, so a PIN offers less protection than a passkey.',
  );

  expect(warning()?.nextElementSibling?.textContent).toContain('Setup requires a connection.');
  expect(card.querySelector('form')?.getAttribute('aria-describedby')).toBe('vault-pin-warning');
  expect(card.querySelector('#vault-pin-confirm')).toBeTruthy();

  workspace.pinDraft.set('012345');
  workspace.pinConfirmation.set('012345');

  const usePasskey = button('Use a passkey instead');

  usePasskey.focus();
  usePasskey.click();

  await harness.fixture.whenStable();

  expect(workspace.pinSetupSelected()).toBe(false);
  expect(workspace.pinDraft()).toBe('');
  expect(workspace.pinConfirmation()).toBe('');
  expect(host.ownerDocument.activeElement).toBe(button('Set up with a passkey'));
  expect(warning()).toBeNull();
  expect(card.querySelector('form')).toBeNull();

  recoveryDownload.set('blob:synthetic-recovery');

  await harness.fixture.whenStable();

  const recovery = host.querySelector('[aria-labelledby="vault-recovery-heading"]');

  expect(recovery?.firstElementChild?.textContent).toBe('Step 2 of 3');
});
