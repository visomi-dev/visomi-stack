import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { ClientDatabase } from '../shared/db/database';
import { VaultSession } from '../shared/vault/vault-session';

import { ExampleVaultWorkspaces } from './example-vault-workspaces';

import { AuthNavigation } from '@visomi-stack/web-angular/app/auth/shared/navigation';
import { DatabaseHttp } from '@visomi-stack/web-angular/app/shared/db/http';

const selected = {
  tenantId: '11111111-1111-4111-8111-111111111111',
  scopeId: '22222222-2222-4222-8222-222222222222',
  owner: true,
  createdAt: '2026-01-01T00:00:00.000Z',
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });

  return { promise, resolve };
}

it('removes only the confirmed vault while the directory refresh is pending', async () => {
  const other = { ...selected, scopeId: '33333333-3333-4333-8333-333333333333' };
  const initial = { items: [selected, other], next: null };
  const refreshed = { ...initial, items: [other] };
  const response = deferred<{ changed: true }>();
  const refreshStarted = deferred<void>();
  const refresh = deferred<typeof refreshed>();
  const vault = vi
    .fn<DatabaseHttp['vault']>()
    .mockResolvedValueOnce(initial)
    .mockReturnValueOnce(response.promise)
    .mockImplementationOnce(() => {
      refreshStarted.resolve();

      return refresh.promise;
    });

  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      ExampleVaultWorkspaces,
      { provide: AuthNavigation, useValue: { openAuth: vi.fn() } },
      { provide: DatabaseHttp, useValue: { vault } },
      { provide: ClientDatabase, useValue: {} },
      { provide: VaultSession, useValue: { localLatestBinding: async () => undefined } },
    ],
  });

  const directory = TestBed.inject(ExampleVaultWorkspaces);
  const signal = new AbortController().signal;

  await directory.load(signal);

  directory.deleting.set(selected);

  const deletion = directory.deleteSelected(signal);

  expect(directory.page()).toEqual(initial);
  expect(vault).toHaveBeenNthCalledWith(
    2,
    `/workspaces/${selected.tenantId}/${selected.scopeId}`,
    { confirmScopeId: selected.scopeId },
    signal,
    'DELETE',
  );

  response.resolve({ changed: true });

  await refreshStarted.promise;

  const pageWhileRefreshing = directory.page();
  const confirmationWhileRefreshing = directory.deleting();

  refresh.resolve(refreshed);

  await deletion;

  expect(pageWhileRefreshing).toEqual(refreshed);
  expect(confirmationWhileRefreshing).toBeNull();
  expect(directory.page()).toEqual(refreshed);
});

it.each([
  { status: 401, code: 'reauthentication_required', navigates: true, succeeds: true },
  { status: 401, code: 'reauthentication_required', navigates: true, succeeds: false },
  { status: 401, code: 'authentication_required', navigates: false, succeeds: false },
  { status: 403, code: 'scope_access_denied', navigates: false, succeeds: false },
])('handles deletion error $status $code with navigation success $succeeds', async (testCase) => {
  const { status, code, navigates, succeeds } = testCase;
  const initial = { items: [selected], next: null };
  const error = new HttpErrorResponse({ status, error: { error: code } });
  const vault = vi.fn<DatabaseHttp['vault']>().mockResolvedValueOnce(initial).mockRejectedValueOnce(error);
  const openAuth = vi.fn().mockReturnValue(succeeds);
  const localLatestBinding = vi.fn();

  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      ExampleVaultWorkspaces,
      { provide: AuthNavigation, useValue: { openAuth } },
      { provide: DatabaseHttp, useValue: { vault } },
      { provide: ClientDatabase, useValue: {} },
      { provide: VaultSession, useValue: { localLatestBinding } },
    ],
  });

  const directory = TestBed.inject(ExampleVaultWorkspaces);
  const { signal } = new AbortController();

  await directory.load(signal);

  directory.deleting.set(selected);

  const deletion = directory.deleteSelected(signal);

  if (succeeds) {
    await expect(deletion).resolves.toBeUndefined();
  } else {
    await expect(deletion).rejects.toBe(error);
  }

  if (navigates) {
    expect(openAuth).toHaveBeenCalledExactlyOnceWith('/reauthenticate', '/');
  } else {
    expect(openAuth).not.toHaveBeenCalled();
  }

  expect(directory.deleting()).toEqual(succeeds ? null : selected);
  expect(directory.page()).toEqual(initial);
  expect(vault).toHaveBeenCalledTimes(2);
  expect(localLatestBinding).not.toHaveBeenCalled();
});
