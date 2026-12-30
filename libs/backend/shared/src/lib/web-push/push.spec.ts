import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { IncomingMessage, type ClientRequest } from 'node:http';
import { request } from 'node:https';
import { Socket } from 'node:net';

import { afterEach, describe, expect, it, vi } from 'vitest';
import type * as WebPush from 'web-push';
import { generateRequestDetails, generateVAPIDKeys } from 'web-push';

import { webPushConfig } from './config';
import { pushEndpoint } from './endpoint';
import { pushPayload, sendPush } from './sender';

vi.mock('web-push', async (importOriginal) => {
  const actual = await importOriginal<typeof WebPush>();

  return { ...actual, generateRequestDetails: vi.fn(actual.generateRequestDetails) };
});

vi.mock('node:https', () => ({ request: vi.fn() }));

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

function outgoingRequest() {
  const outgoing = Object.assign(new EventEmitter(), { end: vi.fn() });

  vi.mocked(request).mockReturnValue(outgoing as unknown as ClientRequest);

  return outgoing;
}

describe('Web Push', () => {
  const keys = generateVAPIDKeys();
  const env = {
    WEB_PUSH_PUBLIC_KEY: keys.publicKey,
    WEB_PUSH_PRIVATE_KEY: keys.privateKey,
    WEB_PUSH_SUBJECT: 'mailto:ops@example.test',
  };
  const subscription = {
    endpoint: 'https://fcm.googleapis.com/send/synthetic',
    keys: { p256dh: generateVAPIDKeys().publicKey, auth: randomBytes(16).toString('base64url') },
  };

  it('requires a complete, matching VAPID pair and explicit contact', () => {
    expect(webPushConfig({})).toBeUndefined();
    expect(webPushConfig(env)).toEqual({ ...keys, subject: env.WEB_PUSH_SUBJECT });
    expect(webPushConfig({ ...env, WEB_PUSH_SUBJECT: 'https://example.test/push' })?.subject).toBe(
      'https://example.test/push',
    );

    for (const invalid of [
      { WEB_PUSH_SUBJECT: env.WEB_PUSH_SUBJECT },
      { ...env, WEB_PUSH_PUBLIC_KEY: generateVAPIDKeys().publicKey },
      { ...env, WEB_PUSH_SUBJECT: undefined },
      { ...env, WEB_PUSH_SUBJECT: 'http://example.test' },
      { ...env, WEB_PUSH_SUBJECT: 'https://operator@example.test/' },
      { ...env, WEB_PUSH_SUBJECT: 'mailto:invalid' },
      { ...env, WEB_PUSH_SUBJECT: 'mailto:ops @example.test' },
    ]) {
      expect(() => webPushConfig(invalid)).toThrow('web_push_configuration_invalid');
    }
  });

  it('restricts delivery to known HTTPS provider hosts', () => {
    for (const host of [
      'fcm.googleapis.com',
      'updates.push.services.mozilla.com',
      'web.push.apple.com',
      'db5.notify.windows.com',
    ]) {
      expect(pushEndpoint(`https://${host}/test?token=synthetic`)?.hostname).toBe(host);
    }

    for (const url of [
      'http://fcm.googleapis.com/test',
      'https://fcm.googleapis.com.example.test/',
      'https://fcm.googleapis.com:8443/',
      'https://fcm.googleapis.com@evil.example.test/',
      'https://127.0.0.1/',
      'https://fcm.googleapis.com/a#fragment',
      'https://fcm.googleapis.com\\target',
    ]) {
      expect(pushEndpoint(url)).toBeUndefined();
    }
  });

  it('builds only a version and kind even when the caller has private data', async () => {
    const data = { name: 'Synthetic User', email: 'person@example.test', amount: 17, count: 23, vault: 'secret' };
    const transport = vi.fn().mockResolvedValue(201);

    expect(pushPayload('activity')).toBe('{"v":1,"kind":"activity"}');

    await expect(sendPush(webPushConfig(env)!, { ...subscription, ...data }, 'activity', transport)).resolves.toBe(201);

    expect(transport).toHaveBeenCalledWith(
      new URL(subscription.endpoint),
      expect.objectContaining({ method: 'POST', body: expect.any(Buffer) }),
    );
    expect(generateRequestDetails).toHaveBeenCalledExactlyOnceWith(
      { endpoint: subscription.endpoint, keys: subscription.keys },
      '{"v":1,"kind":"activity"}',
      expect.objectContaining({ topic: 'activity' }),
    );
  });

  it.each([
    ['https://fcm.googleapis.com.example.test/send/synthetic', 'test'],
    [subscription.endpoint, 'Invalid Topic'],
  ])('rejects invalid destinations or topics before generating a request (%s, %s)', async (endpoint, kind) => {
    await expect(sendPush(webPushConfig(env)!, { ...subscription, endpoint }, kind)).resolves.toBe(0);

    expect(generateRequestDetails).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  it.each([201, 307])('returns HTTP %i after one POST and closes the provider response', async (statusCode) => {
    const outgoing = outgoingRequest();
    const response = new IncomingMessage(new Socket());

    Object.assign(response, { statusCode, headers: { location: 'https://other.example.test/synthetic' } });
    const destroy = vi.spyOn(response, 'destroy');
    const delivery = sendPush(webPushConfig(env)!, subscription, 'test');

    expect(request).toHaveBeenCalledExactlyOnceWith(
      new URL(subscription.endpoint),
      expect.objectContaining({ method: 'POST', agent: false, signal: expect.any(AbortSignal) }),
      expect.any(Function),
    );
    expect(outgoing.end).toHaveBeenCalledExactlyOnceWith(expect.any(Buffer));

    vi.mocked(request).mock.calls[0][2]!(response);

    await expect(delivery).resolves.toBe(statusCode);

    expect(destroy).toHaveBeenCalledOnce();
    expect(request).toHaveBeenCalledOnce();
  });

  it('applies a five-second deadline and propagates the request abort before headers arrive', async () => {
    const outgoing = outgoingRequest();
    const deadline = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal);
    const delivery = sendPush(webPushConfig(env)!, subscription, 'test');
    const [, options] = vi.mocked(request).mock.calls[0];
    const abort = new Error('synthetic request aborted', { cause: new DOMException('deadline', 'TimeoutError') });

    expect(timeout).toHaveBeenCalledExactlyOnceWith(5000);
    expect(options.signal).toBe(deadline.signal);
    options.signal?.addEventListener('abort', () => outgoing.emit('error', abort));

    const result = expect(delivery).rejects.toBe(abort);

    deadline.abort();

    await result;

    expect(request).toHaveBeenCalledOnce();
  });

  it('rejects a connection failure without retrying the endpoint', async () => {
    const outgoing = outgoingRequest();
    const error = new Error('synthetic connection failure');
    const delivery = sendPush(webPushConfig(env)!, subscription, 'test');

    outgoing.emit('error', error);

    await expect(delivery).rejects.toBe(error);

    expect(request).toHaveBeenCalledOnce();
  });
});
