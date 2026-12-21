import type { Database } from '@visomi-stack/backend-db';
import { REALTIME_PUBLISHER } from '@visomi-stack/backend-shared';
import type { Request, Response } from 'express';
import { expect, it, vi } from 'vitest';

import { authService } from '../../../tests/support/injection';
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

function fixture(origin: string) {
  const notifySession = vi.fn().mockRejectedValue(new Error('synthetic_notification_unavailable'));
  const sessionResponses = authService(SessionResponses, {} as Database, config, [
    { provide: REALTIME_PUBLISHER, useValue: { notifySession } },
  ]);
  const session = {
    csrf: 'synthetic-csrf',
    save: vi.fn((done) => done()),
    destroy: vi.fn((done) => done()),
  };
  const request = {
    sessionID: 'synthetic-session',
    isAuthenticated: () => true,
    session,
    user: current,
    logIn: vi.fn(),
  } as unknown as Request;
  const response = {
    locals: { requestOrigin: origin },
    json: vi.fn(),
    clearCookie: vi.fn(),
    status: vi.fn().mockReturnValue({ end: vi.fn() }),
  } as unknown as Response;

  return { sessionResponses, request, response, session, notifySession };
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
