import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';

import { AuthenticatedLayout } from '../../layouts/authenticated-layout/authenticated-layout';

import { Journey } from '@visomi-stack/web-angular/app/auth/shared/journey';
import { AuthNavigation } from '@visomi-stack/web-angular/app/auth/shared/navigation';
import type { SessionSnapshot } from '@visomi-stack/web-angular/app/auth/session/models';
import { anonymousSession, Session } from '@visomi-stack/web-angular/app/auth/session/session';

@Component({ template: '' })
class SignInTarget {}

const flows = [{ path: 'home', component: AuthenticatedLayout, access: 'full' }] as const;

async function openFlow({ path, access }: (typeof flows)[number]) {
  const snapshot = signal<SessionSnapshot>({
    authenticated: true,
    user: { id: 'synthetic', email: 'demo@example.test', emailVerified: true },
    access,
    method: 'password',
    nextStep: ({ unverified: 'verify_email', enrollment: 'enroll_method', full: null } as const)[access],
  });
  const session = {
    snapshot,
    status: () => 'ready' as const,
    user: () => snapshot().user,
    full: () => snapshot().access === 'full',
    cancellation: () => new AbortController().signal,
    cancelOperations: vi.fn(),
    operationVersion: () => 0,
    token: vi.fn().mockResolvedValue('synthetic-csrf'),
    clear: vi.fn(() => snapshot.set(anonymousSession)),
    load: vi.fn<Session['load']>().mockResolvedValue(undefined),
  };

  TestBed.configureTestingModule({
    providers: [
      provideRouter([...flows, { path: 'auth/sign-in', component: SignInTarget }]),
      provideHttpClient(),
      provideHttpClientTesting(),
      Journey,
      { provide: Session, useValue: session },
    ],
  });

  const harness = await RouterTestingHarness.create(`/${path}`);
  const journey = TestBed.inject(Journey);

  journey.start('email', { flowId: 'synthetic', expiresAt: '2099-01-01T00:00:00Z' });
  const clearNotification = vi.spyOn(TestBed.inject(AuthNavigation), 'clearNotification');

  await harness.fixture.whenStable();

  const signOut = [...harness.routeNativeElement!.querySelectorAll('button')].find(
    (button) => button.textContent.trim() === 'Sign out',
  )!;
  const http = TestBed.inject(HttpTestingController);
  const router = TestBed.inject(Router);

  return { harness, signOut, http, session, journey, clearNotification, router };
}

it.each(flows)('signs out from $path and only clears its own flow state', async (flow) => {
  const { signOut, http, session, journey, clearNotification, router } = await openFlow(flow);

  signOut.click();

  await Promise.resolve();

  const request = http.expectOne({ method: 'POST', url: '/api/auth/logout' });

  expect(request.request.body).toEqual({});
  expect(session.cancelOperations).toHaveBeenCalledBefore(session.token);
  expect(session.clear).not.toHaveBeenCalled();
  request.flush(null, { status: 204, statusText: 'No Content' });

  await vi.waitFor(() => expect(router.url).toBe('/auth/sign-in'));

  expect(session.clear).toHaveBeenCalledOnce();
  expect(journey.challenge()).not.toBeNull();
  expect(clearNotification).toHaveBeenCalledTimes(1);
  expect(session.load).not.toHaveBeenCalled();
});

it('continues from the authenticated layout if a failed request already ended the session', async () => {
  const { signOut, http, session, clearNotification, router } = await openFlow(flows[0]);

  session.load.mockImplementationOnce(async () => session.snapshot.set(anonymousSession));
  signOut.click();

  await Promise.resolve();

  http.expectOne('/api/auth/logout').flush({ error: 'csrf_invalid' }, { status: 403, statusText: 'Forbidden' });

  await vi.waitFor(() => expect(router.url).toBe('/auth/sign-in'));

  expect(session.load).toHaveBeenCalledExactlyOnceWith(true);
  expect(session.clear).not.toHaveBeenCalled();
  expect(clearNotification).not.toHaveBeenCalled();
});

it.each(flows)('keeps $path open when logout fails and the session remains active', async (flow) => {
  const { harness, signOut, http, session, journey, clearNotification, router } = await openFlow(flow);

  signOut.click();

  await Promise.resolve();

  http.expectOne('/api/auth/logout').flush({ error: 'csrf_invalid' }, { status: 403, statusText: 'Forbidden' });

  await vi.waitFor(() => expect(harness.routeNativeElement?.textContent).toContain('Your session changed.'));

  expect(router.url).toBe(`/${flow.path}`);
  expect(session.load).toHaveBeenCalledTimes(1);
  expect(session.clear).not.toHaveBeenCalled();
  expect(journey.challenge()).not.toBeNull();
  expect(clearNotification).not.toHaveBeenCalled();
});
