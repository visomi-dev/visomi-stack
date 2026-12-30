import type { Database } from '@visomi-stack/backend-db';
import { REALTIME_PUBLISHER } from '@visomi-stack/backend-shared';
import type { Request, Response } from 'express';
import { expect, it, vi } from 'vitest';

import { authService } from '../../../tests/support/injection';
import { Recovery } from '../recovery/service';
import { authConfig } from '../shared/config';
import type { Principal } from '../shared/identity';

import { SessionResponses } from './response';

const config = authConfig({
  origin: 'https://auth.example.test',
  rpId: 'auth.example.test',
  secret: 'synthetic-session-key-32-bytes-minimum',
  destinations: { app: 'https://app.example.test', vault: 'https://vault.example.test' },
});
const current: Principal = {
  id: 'synthetic-identity',
  email: 'person@example.test',
  emailVerified: true,
  level: 'full',
  method: 'password',
  secondFactor: 'totp',
  authenticatedAt: 123,
  version: 1,
};

function fixture(origin: string, realtime = true) {
  const notifySession = vi.fn().mockRejectedValue(new Error('synthetic_notification_unavailable'));
  const bindGrant = vi.fn();
  const logIn = vi.fn((_user: Express.User, done: (error?: Error) => void) => done());
  const sessionResponses = authService(SessionResponses, {} as Database, config, [
    ...(realtime ? [{ provide: REALTIME_PUBLISHER, useValue: { notifySession } }] : []),
    { provide: Recovery, useValue: { bindGrant } },
  ]);
  const session = {
    csrf: 'synthetic-csrf',
    save: vi.fn((done) => done()),
    destroy: vi.fn((done) => done()),
  };
  const request = {
    sessionID: 'synthetic-session',
    isAuthenticated: () => true,
    get: vi.fn(),
    session,
    user: current,
    logIn,
  } as unknown as Request;
  const response = {
    locals: { requestOrigin: origin },
    json: vi.fn(),
    clearCookie: vi.fn(),
    status: vi.fn().mockReturnValue({ end: vi.fn() }),
  } as unknown as Response;

  return { sessionResponses, request, response, session, notifySession, bindGrant };
}

it('updates the same principal on an account mutation without replacing host cookies', async () => {
  const f = fixture(config.destinations!.app);
  const updated = { ...current, version: 2 };

  await f.sessionResponses.send(f.request, f.response, updated);

  expect(f.response.json).toHaveBeenCalledWith(expect.objectContaining({ access: 'full', csrfToken: f.session.csrf }));
  expect(f.request.session.passport?.user).toMatchObject({ id: current.id, version: 2, secondFactor: 'totp' });
  expect(f.session.save).toHaveBeenCalledOnce();
  expect(f.request.logIn).not.toHaveBeenCalled();
});

it.each([
  { ...current, id: 'another-identity' },
  { ...current, level: 'recovery' as const },
])('rejects an account mutation that changes identity or access', async (updated) => {
  const f = fixture(config.destinations!.app);

  await expect(f.sessionResponses.send(f.request, f.response, updated)).rejects.toMatchObject({
    code: 'identity_mismatch',
  });

  expect(f.session.save).not.toHaveBeenCalled();
});

it('destroys the shared session before clearing the vault cookie even when notification fails', async () => {
  const f = fixture(config.destinations!.vault);

  await f.sessionResponses.send(f.request, f.response, null);

  expect(f.session.destroy).toHaveBeenCalledOnce();
  expect(f.notifySession).toHaveBeenCalledWith(f.request.sessionID);
  expect(f.response.clearCookie).toHaveBeenCalledExactlyOnceWith('__Host-visomi.vault', {
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    path: '/',
  });
  expect(f.response.status).toHaveBeenCalledWith(204);
});

it('rotates the CSRF token and records the platform during session establishment', async () => {
  const f = fixture(config.origin);

  vi.mocked(f.request.get).mockReturnValue('linux');

  await f.sessionResponses.establish(f.request, current);

  expect(f.request.logIn).toHaveBeenCalledOnce();
  expect(f.request.session.csrf).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(f.request.session.platform).toBe('linux');
  expect(f.session.save).toHaveBeenCalledOnce();
});

it('saves replacement sessions and binds a restricted grant to the new session', async () => {
  const f = fixture(config.origin);
  const grant = { ...current, grantId: 'synthetic-grant', level: 'recovery' as const };

  await f.sessionResponses.send(f.request, f.response, grant);

  expect(f.bindGrant).toHaveBeenCalledExactlyOnceWith(f.request.sessionID, f.request.sessionID, grant);
  expect(f.request.session.platform).toBe('web');
});

it('can sign out without a realtime publisher', async () => {
  const f = fixture(config.origin, false);

  await f.sessionResponses.send(f.request, f.response, null);

  expect(f.response.status).toHaveBeenCalledWith(204);
  expect(f.notifySession).not.toHaveBeenCalled();
});
