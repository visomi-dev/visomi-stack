import { createHash } from 'node:crypto';

import { DATABASE_POOL, type Database } from '@visomi-stack/backend-db';
import type { Request, Response } from 'express';
import { expect, it, vi } from 'vitest';

import { authService } from '../../../tests/support/injection';
import { SessionResponses } from '../sessions/response';
import { authConfig } from '../shared/config';
import type { Principal } from '../shared/identity';

import { createNativeRouter, NativeSignInController } from './router';

const verifier = 'v'.repeat(43);
const input = {
  app: 'desktop',
  redirect: 'dev.example.app:/auth/return?fixed=1',
  challenge: createHash('sha256').update(verifier).digest('base64url'),
  state: 'synthetic-app-state',
};

function fixture() {
  const config = authConfig({
    origin: 'https://example.test',
    rpId: 'example.test',
    secret: 'synthetic-session-key-32-bytes-minimum',
    nativeAppsJson: JSON.stringify([{ id: input.app, name: 'Example Desktop', returnUrls: [input.redirect] }]),
  });
  const user = {
    id: 'synthetic-identity',
    email: 'person@example.test',
    emailVerified: true,
    level: 'full',
    method: 'password',
    secondFactor: 'email',
    authenticatedAt: Date.now(),
    version: 1,
  } satisfies Principal;
  const account = {
    email: user.email,
    authVersion: user.version,
    emailVerifiedAt: new Date(),
    passwordHash: 'synthetic-hash',
  };
  const where = vi.fn().mockResolvedValue([account]);
  const db = { select: () => ({ from: () => ({ where }) }) } as unknown as Database;
  const query = vi.fn();
  const establish = vi.fn();
  const controller = authService(NativeSignInController, db, config, [
    NativeSignInController,
    { provide: DATABASE_POOL, useValue: { query } },
    { provide: SessionResponses, useValue: { establish } },
  ]);
  const browser = { user, sessionID: 'synthetic-source' } as unknown as Request;
  const native = { isAuthenticated: () => true, session: { csrf: 'rotated-csrf' } } as unknown as Request;
  const json = vi.fn();
  const response = { json } as unknown as Response;

  return { controller, browser, native, response, json, user, account, query, establish, where };
}

it('registers validation, authorization and exchange operations and returns only the app name from validation', () => {
  const f = fixture();
  const authenticate = vi.fn(() => vi.fn());
  const router = createNativeRouter(f.controller, authenticate);

  expect(authenticate).toHaveBeenCalledOnce();
  expect(router.stack.map((entry) => entry.route?.path)).toEqual([
    '/native/validate',
    '/native/authorize',
    '/native/exchange',
  ]);
  f.controller.validate(f.native, f.response, { body: input });
  expect(f.json).toHaveBeenCalledExactlyOnceWith({ name: 'Example Desktop' });
  expect(f.query).not.toHaveBeenCalled();

  expect(() => f.controller.validate(f.native, f.response, { body: { ...input, app: 'unknown' } })).toThrow(
    expect.objectContaining({ code: 'native_request_invalid' }),
  );
});

it('binds a short-lived hashed code to the registered request and copies the original proof to the new session', async () => {
  const f = fixture();

  await f.controller.authorize(f.browser, f.response, { body: input });

  const callback = new URL(f.json.mock.calls[0][0].url);
  const code = callback.searchParams.get('code')!;
  const [statement, [key, data]] = f.query.mock.calls[0];

  expect(callback.searchParams.get('state')).toBe(input.state);
  expect(callback.searchParams.get('fixed')).toBe('1');
  expect(code).toMatch(/^[\w-]{43}$/);
  expect(statement).toContain("interval '60 seconds'");
  expect(key).toMatch(/^native-sign-in:[\w-]{43}$/);
  expect(key).not.toContain(code);
  expect(data).not.toContain(input.redirect);
  expect(JSON.parse(data)).toMatchObject({
    source: f.browser.sessionID,
    principal: { authenticatedAt: f.user.authenticatedAt, method: 'password', secondFactor: 'email' },
  });

  f.query.mockResolvedValueOnce({ rows: [{ principal: JSON.parse(data).principal }] });

  await f.controller.exchange(f.native, f.response, { body: { ...input, code, verifier } });

  expect(f.query.mock.calls[1][0]).toContain('DELETE FROM auth_sessions');
  expect(f.query.mock.calls[1][1]).toEqual([key]);
  expect(f.establish).toHaveBeenCalledExactlyOnceWith(f.native, expect.objectContaining(f.user));
  expect(f.json).toHaveBeenLastCalledWith(expect.objectContaining({ csrfToken: 'rotated-csrf' }));
});

it('requires registered redirects and fresh browser proof before storing a code', async () => {
  const f = fixture();

  await expect(
    f.controller.authorize(f.browser, f.response, { body: { ...input, redirect: 'https://other.test' } }),
  ).rejects.toMatchObject({
    code: 'native_request_invalid',
  });

  f.user.authenticatedAt -= 3600_000;

  await expect(f.controller.authorize(f.browser, f.response, { body: input })).rejects.toMatchObject({
    code: 'reauthentication_required',
  });

  expect(f.query).not.toHaveBeenCalled();
});

it('returns one failure for unusable codes and preserves existing authenticated sessions', async () => {
  const f = fixture();
  const body = { ...input, code: 'c'.repeat(43), verifier };
  const invalid = { code: 'native_exchange_invalid', status: 401 };

  await expect(f.controller.exchange(f.browser, f.response, { body })).rejects.toMatchObject(invalid);

  await expect(
    f.controller.exchange(f.native, f.response, { body: { ...body, app: 'unknown' } }),
  ).rejects.toMatchObject(invalid);

  f.query.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [{ principal: f.user }] });

  await expect(f.controller.exchange(f.native, f.response, { body })).rejects.toMatchObject(invalid);

  f.account.emailVerifiedAt = null as unknown as Date;

  await expect(f.controller.exchange(f.native, f.response, { body })).rejects.toMatchObject(invalid);

  expect(f.establish).not.toHaveBeenCalled();
});
