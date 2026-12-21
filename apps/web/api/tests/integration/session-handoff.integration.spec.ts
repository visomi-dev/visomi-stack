import { createHash, randomBytes } from 'node:crypto';

import type { Request, Response } from 'express';
import { expect, it, vi } from 'vitest';

import { authConfig, createAuthentication } from '../../src/app';
import type { Principal } from '../../src/auth/shared/identity';

import { authenticationFixture } from './support/auth';

const f = authenticationFixture();
const authOrigin = 'https://auth.example.test';
const appOrigin = 'https://app.example.test';
const vaultOrigin = 'https://vault.example.test';
const target = '/app/en/db-example/vault';
const config = authConfig({
  origin: authOrigin,
  rpId: 'auth.example.test',
  destinations: { app: appOrigin, vault: vaultOrigin },
  secret: 'synthetic-auth-handoff-secret-for-tests',
});

it('redeems a durable code exactly once at its bound destination with the browser verifier', async () => {
  const { userId } = await f.signup();
  const {
    rows: [session],
  } = await f.pool.query<{ sid: string; user: Principal }>(
    `SELECT sid, sess->'passport'->'user' AS "user"
     FROM auth_sessions WHERE sess->'passport'->'user'->>'id' = $1`,
    [userId],
  );
  const request = { sessionID: session.sid, user: { ...session.user, emailVerified: true } } as Request;
  const runtime = () => createAuthentication({ config, database: f.db, pool: f.pool });
  const primary = runtime();
  const secondary = runtime();
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const response = { cookie: vi.fn() } as unknown as Response;
  const anonymous = {} as Request;
  const attempts = (code: string, proof = verifier, origin = vaultOrigin, caller = anonymous) =>
    secondary.handoff.exchange(caller, response, code, proof, origin);

  expect(primary.realtime.readSession).toBe(primary.surfaces?.vault[0]);

  await expect(primary.handoff.issue(anonymous, challenge, vaultOrigin, target)).rejects.toMatchObject({
    code: 'authentication_required',
  });

  const code = await primary.handoff.issue(request, challenge, vaultOrigin, target);

  await expect(attempts(code, verifier, appOrigin)).rejects.toMatchObject({ code: 'authentication_required' });

  await expect(attempts(code, randomBytes(32).toString('base64url'))).rejects.toMatchObject({
    code: 'authentication_required',
  });

  expect(response.cookie).not.toHaveBeenCalled();
  const results = await Promise.allSettled([attempts(code), attempts(code)]);

  expect(results.filter((result) => result.status === 'fulfilled')).toEqual([{ status: 'fulfilled', value: target }]);
  expect(response.cookie).toHaveBeenCalledExactlyOnceWith('__Host-visomi.vault', expect.stringMatching(/^s:/), {
    httpOnly: true,
    path: '/',
    sameSite: 'lax',
    secure: true,
    maxAge: config.sessionMaxAge,
  });

  const mismatch = await primary.handoff.issue(request, challenge, vaultOrigin, target);

  await expect(attempts(mismatch, verifier, vaultOrigin, { user: { id: 'other' } } as Request)).rejects.toMatchObject({
    code: 'identity_mismatch',
  });

  const expired = await primary.handoff.issue(request, challenge, vaultOrigin, target);
  const {
    rows: [record],
  } = await f.pool.query<{ sid: string; lifetime: number }>(
    `SELECT sid, EXTRACT(EPOCH FROM (expire - created_at))::int AS lifetime
     FROM auth_sessions WHERE sid LIKE 'session-handoff:%'`,
  );

  expect(record.lifetime).toBe(60);

  await f.pool.query('UPDATE auth_sessions SET expire = now() WHERE sid = $1', [record.sid]);

  await expect(attempts(expired)).rejects.toMatchObject({ code: 'authentication_required' });

  const revoked = await primary.handoff.issue(request, challenge, vaultOrigin, target);

  await f.pool.query('UPDATE auth_sessions SET revoked_at = now() WHERE sid = $1', [session.sid]);

  await expect(attempts(revoked)).rejects.toMatchObject({ code: 'authentication_required' });

  expect(response.cookie).toHaveBeenCalledTimes(1);
});
