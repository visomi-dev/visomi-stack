import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';

import type { WebPushConfig } from '@visomi-stack/backend-shared/web-push';
import { httpErrorHandler } from '@visomi-stack/web-backend-shared';
import express, { type Request, type RequestHandler, type Response } from 'express';
import { describe, expect, it, vi } from 'vitest';

import { config, current, session, storage, user } from '../../tests/support/auth-state';
import type { AuthRuntime } from '../auth/runtime';

import type { PushRegistration } from './contract';
import { createPushRouter } from './router';
import { PushNotifications } from './service';

const path = '/notifications/push';
const origin = 'https://vault.example.test';
const csrf = 'synthetic-csrf';
const pushConfig = {
  publicKey: 'synthetic-public',
  privateKey: 'synthetic-private',
  subject: 'mailto:push@example.test',
};
const registration: PushRegistration = {
  endpoint: 'https://fcm.googleapis.com/send/synthetic-recipient',
  keys: { p256dh: `B${'A'.repeat(86)}`, auth: 'A'.repeat(22) },
  locale: 'es',
};

type RequestOptions = { headers?: Record<string, string>; actor?: Express.User | null; sid?: string };

function fixture(settings: WebPushConfig | null = pushConfig, results: unknown[] = []) {
  const { db } = storage(results);
  const hits = new Map<string, number>();
  const increment = vi.fn(async (key: string) => {
    const totalHits = (hits.get(key) ?? 0) + 1;

    hits.set(key, totalHits);

    return { totalHits };
  });
  const requireInitialized = vi.fn<RequestHandler>((_request, _response, next) => next());
  const auth = {
    config: { ...config, destinations: { vault: origin } },
    requireInitialized,
    requestLimits: { increment, decrement: vi.fn(), resetKey: vi.fn() },
  } as unknown as AuthRuntime;
  const push = new PushNotifications(db, settings ?? undefined);
  const app = express().use(createPushRouter(auth, push), httpErrorHandler);

  function dispatch(method: string, url = path, body?: unknown, options: RequestOptions = {}) {
    const request = new IncomingMessage(new Socket()) as Request;
    const response = new ServerResponse(request);
    const data = body === undefined ? undefined : JSON.stringify(body);

    request.method = method;
    request.url = url;
    request.headers = {
      host: new URL(origin).host,
      origin,
      'sec-fetch-site': 'same-origin',
      'x-csrf-token': csrf,
      ...options.headers,
    };

    if (data !== undefined) {
      request.headers['content-type'] = 'application/json';
      request.headers['content-length'] = String(Buffer.byteLength(data));
    }

    Object.assign(request, {
      sessionID: options.sid ?? session.sid,
      session: { csrf },
      user: options.actor === null ? undefined : (options.actor ?? current),
    });

    return new Promise<{ status: number; body: unknown; headers: ReturnType<ServerResponse['getHeaders']> }>(
      (resolve, reject) => {
        vi.spyOn(response, 'end').mockImplementation((chunk?: unknown) => {
          resolve({
            status: response.statusCode,
            body: chunk ? JSON.parse(String(chunk)) : undefined,
            headers: response.getHeaders(),
          });

          return response;
        });
        app(request, response as Response, reject);

        if (data !== undefined) {
          request.push(data);
        }

        request.push(null);
      },
    );
  }

  return { dispatch, push, increment, requireInitialized };
}

describe('push router', () => {
  it('reads, registers and removes only the authenticated browser’s subscription', async () => {
    const { dispatch, push, requireInitialized } = fixture();
    const view = {
      publicKey: pushConfig.publicKey,
      subscription: { endpoint: registration.endpoint, locale: registration.locale },
    };
    const status = vi.spyOn(push, 'status').mockResolvedValue(view);
    const register = vi.spyOn(push, 'register').mockResolvedValue(undefined);
    const remove = vi.spyOn(push, 'remove').mockResolvedValue(undefined);

    await expect(dispatch('GET')).resolves.toMatchObject({
      status: 200,
      body: view,
      headers: { 'cache-control': 'private, no-store', vary: 'Cookie' },
    });

    await expect(dispatch('PUT', path, registration)).resolves.toMatchObject({ status: 204, body: undefined });

    await expect(dispatch('DELETE')).resolves.toMatchObject({ status: 204, body: undefined });

    expect(requireInitialized).toHaveBeenCalledTimes(3);
    expect(status).toHaveBeenCalledExactlyOnceWith(session.sid, user.id);
    expect(register).toHaveBeenCalledExactlyOnceWith(session.sid, current, registration);
    expect(remove).toHaveBeenCalledExactlyOnceWith(session.sid, user.id);
  });

  it('limits test sends per authenticated user across sessions and emits a retry interval', async () => {
    const { dispatch, push, increment } = fixture();
    const test = vi.spyOn(push, 'test').mockResolvedValue(undefined);
    const testPath = `${path}/test`;
    const otherSession = 'synthetic-other-session';
    const otherUser = { ...current, id: '77777777-7777-4777-8777-777777777777' };

    await expect(dispatch('POST', testPath, {})).resolves.toMatchObject({ status: 204 });

    await expect(dispatch('POST', testPath, {}, { sid: otherSession })).resolves.toMatchObject({ status: 204 });

    await expect(dispatch('POST', testPath, {}, { sid: otherSession })).resolves.toMatchObject({
      status: 429,
      body: { error: 'rate_limited' },
      headers: { 'retry-after': '60', 'cache-control': 'private, no-store' },
    });

    await expect(dispatch('POST', testPath, {}, { actor: otherUser })).resolves.toMatchObject({ status: 204 });

    expect(test.mock.calls).toEqual([
      [session.sid, user.id, 'test'],
      [otherSession, user.id, 'test'],
      [session.sid, otherUser.id, 'test'],
    ]);
    const testKeys = increment.mock.calls.flat().filter((key) => key.startsWith('push-test:'));

    expect(testKeys).toHaveLength(4);
    expect(testKeys[0]).toMatch(/^push-test:[0-9a-f]{64}$/);
    expect(testKeys.slice(0, 3)).toEqual([testKeys[0], testKeys[0], testKeys[0]]);
    expect(testKeys[3]).not.toBe(testKeys[0]);
  });

  it.each<{ options: RequestOptions; status: number; code: string }>([
    { options: { actor: null }, status: 401, code: 'authentication_required' },
    { options: { headers: { host: 'other.example.test' } }, status: 403, code: 'permission_denied' },
    { options: { headers: { origin: config.origin } }, status: 403, code: 'permission_denied' },
    { options: { headers: { 'sec-fetch-site': 'same-site' } }, status: 403, code: 'permission_denied' },
    { options: { headers: { 'sec-fetch-site': 'cross-site' } }, status: 403, code: 'permission_denied' },
    { options: { headers: { 'x-csrf-token': '' } }, status: 403, code: 'csrf_invalid' },
  ])('rejects an invalid browser mutation before calling the service (%j)', async ({ options, status, code }) => {
    const { dispatch, push } = fixture();
    const register = vi.spyOn(push, 'register').mockResolvedValue(undefined);

    await expect(dispatch('PUT', path, registration, options)).resolves.toMatchObject({
      status,
      body: { error: code },
    });

    expect(register).not.toHaveBeenCalled();
  });

  it('checks configuration and the registration contract before delegating', async () => {
    const disabled = fixture(null);
    const active = fixture();
    const register = vi.spyOn(active.push, 'register').mockResolvedValue(undefined);

    await expect(disabled.dispatch('DELETE')).resolves.toMatchObject({
      status: 503,
      body: { error: 'push_unavailable' },
    });

    await expect(
      active.dispatch('PUT', path, { ...registration, endpoint: 'https://other.example.test/synthetic' }),
    ).resolves.toMatchObject({
      status: 400,
      body: { error: 'request_invalid' },
    });

    expect(register).not.toHaveBeenCalled();
  });

  it('keeps endpoint and database error text out of the HTTP error response', async () => {
    const { dispatch } = fixture(pushConfig, [new Error(`synthetic database error for ${registration.endpoint}`)]);

    await expect(dispatch('GET')).resolves.toMatchObject({
      status: 503,
      body: { error: 'authentication_unavailable' },
      headers: { 'cache-control': 'private, no-store', vary: 'Cookie' },
    });
  });
});
