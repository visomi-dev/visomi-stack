import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router } from '@angular/router';
import { VaultError } from '@visomi-stack/shared-db';

import { ExampleWorkspace } from '../../example-workspace';

import { VaultExample } from './vault-example';
import { VaultExampleNavigation } from './vault-example-navigation';

it.each([
  new HttpErrorResponse({ status: 403, error: { error: 'device_approval_required' } }),
  new VaultError('device-approval-required'),
])('routes an unenrolled device to the existing pairing screen', async (error) => {
  const navigate = vi.fn().mockResolvedValue(true);
  const target = { tenantId: 'tenant', scopeId: 'scope', objectId: 'note' };

  TestBed.configureTestingModule({
    providers: [VaultExampleNavigation, { provide: Router, useValue: { navigate } }],
  });

  const navigation = TestBed.inject(VaultExampleNavigation);

  await navigation.linkDeviceIfRequired(new VaultError('revision-conflict'), target);

  expect(navigate).not.toHaveBeenCalled();

  await navigation.linkDeviceIfRequired(error, target);

  expect(navigate).toHaveBeenCalledExactlyOnceWith(['/security'], { queryParams: target });
});

it('routes a verified local vault to unlock when the backup service is unavailable', async () => {
  const target = { tenantId: 'tenant', scopeId: 'scope', objectId: 'note' };
  const switchView = vi.fn();
  const enrolled = signal(false);

  TestBed.configureTestingModule({
    providers: [
      { provide: ActivatedRoute, useValue: { firstChild: null } },
      { provide: VaultExampleNavigation, useValue: { switchView } },
      {
        provide: ExampleWorkspace,
        useValue: {
          canUnlockPin: () => false,
          busy: () => false,
          bindingLoaded: () => true,
          enrolled,
          hasBinding: enrolled,
          vaultReady: () => false,
          target: () => target,
        },
      },
    ],
  }).overrideComponent(VaultExample, { set: { providers: [], template: '' } });

  const fixture = TestBed.createComponent(VaultExample);

  await fixture.whenStable();

  expect(switchView).not.toHaveBeenCalled();
  enrolled.set(true);

  await fixture.whenStable();

  expect(switchView).toHaveBeenCalledExactlyOnceWith(true, target);
});
