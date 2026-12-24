import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { of } from 'rxjs';

import { ExampleAvailability } from '../../example-availability';

import { CloudExample } from './cloud-example';
import { CloudWorkspace } from './cloud-workspace';

import { BrowserRealtimeSession } from '@visomi-stack/web-angular/app/auth/session/browser-realtime-session';
import { DatabaseHttp } from '@visomi-stack/web-angular/app/shared/db/http';

it('keeps one workspace recovery alert and the same link through repeated denials', async () => {
  const params = convertToParamMap({
    tenantId: '11111111-1111-4111-8111-111111111111',
    scopeId: '22222222-2222-4222-8222-222222222222',
  });
  const cloud = vi
    .fn()
    .mockRejectedValue(new HttpErrorResponse({ status: 403, error: { error: 'scope_access_denied' } }));
  const cloudChanges = signal(0);

  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: ActivatedRoute, useValue: { snapshot: { paramMap: params }, paramMap: of(params) } },
      { provide: DatabaseHttp, useValue: { cloud } },
      { provide: ExampleAvailability, useValue: { checked: signal(true), enabled: signal(true) } },
      { provide: BrowserRealtimeSession, useValue: { cloudChanges } },
    ],
  });
  const fixture = TestBed.createComponent(CloudExample);
  const workspace = fixture.debugElement.injector.get(CloudWorkspace);

  await vi.waitFor(() => expect(workspace.readError()).toBeTruthy());

  await fixture.whenStable();

  const host = fixture.nativeElement as HTMLElement;
  const alert = host.querySelector('[role="alert"]');

  expect(alert?.textContent?.trim()).toBe('This workspace doesn’t exist or this account doesn’t have access.');
  const link = host.querySelector('a[href="/db-example/cloud"]');

  expect(link?.textContent?.trim()).toBe('Go to Cloud workspaces');

  workspace.actionError.set({ area: 'editor', message: 'Synthetic action error' });
  cloudChanges.set(1);

  await fixture.whenStable();

  expect(cloud).toHaveBeenCalledTimes(2);
  expect(host.querySelectorAll('[role="alert"]')).toHaveLength(1);
  expect(host.querySelector('[role="alert"]')).toBe(alert);
  expect(host.querySelector('a[href="/db-example/cloud"]')).toBe(link);
});

it('resets native note validation after a successful save and retains the draft on failure', async () => {
  const params = convertToParamMap({
    tenantId: '11111111-1111-4111-8111-111111111111',
    scopeId: '22222222-2222-4222-8222-222222222222',
  });
  const notes = { items: [], next: null, canWrite: true };
  const cloud = vi
    .fn()
    .mockResolvedValueOnce(notes)
    .mockRejectedValueOnce(new Error('Synthetic save failure'))
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce(notes);

  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: ActivatedRoute, useValue: { snapshot: { paramMap: params }, paramMap: of(params) } },
      { provide: DatabaseHttp, useValue: { cloud } },
      { provide: ExampleAvailability, useValue: { checked: signal(true), enabled: signal(true) } },
    ],
  });
  const fixture = TestBed.createComponent(CloudExample);

  await fixture.whenStable();

  const host = fixture.nativeElement as HTMLElement;
  const title = host.querySelector<HTMLInputElement>('#cloud-note-title')!;
  const form = title.form!;
  const invalid = vi.fn();
  const reset = vi.fn();

  title.addEventListener('invalid', invalid);
  form.addEventListener('reset', reset);
  form.requestSubmit();

  expect(invalid).toHaveBeenCalledOnce();
  expect(cloud).toHaveBeenCalledTimes(1);

  title.value = 'Synthetic note';
  title.dispatchEvent(new Event('input'));
  form.requestSubmit();

  await fixture.whenStable();

  expect(cloud).toHaveBeenCalledTimes(2);
  expect(reset).not.toHaveBeenCalled();
  expect(title.value).toBe('Synthetic note');

  form.requestSubmit();

  await fixture.whenStable();

  expect(reset).toHaveBeenCalledOnce();
  expect(title.value).toBe('');
  expect(new FormData(form).get('cloud-audience')).toBe('owner');
  form.requestSubmit();

  expect(invalid).toHaveBeenCalledTimes(2);
  expect(cloud).toHaveBeenCalledTimes(4);
});
