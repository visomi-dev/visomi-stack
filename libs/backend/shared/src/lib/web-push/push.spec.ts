import { randomBytes } from 'node:crypto';

import { describe, expect, it, vi } from 'vitest';
import type * as WebPush from 'web-push';
import { generateRequestDetails, generateVAPIDKeys } from 'web-push';

import { webPushConfig } from './config';
import { pushEndpoint } from './endpoint';
import { pushPayload, sendPush } from './sender';

vi.mock('web-push', async (importOriginal) => {
  const actual = await importOriginal<typeof WebPush>();

  return { ...actual, generateRequestDetails: vi.fn(actual.generateRequestDetails) };
});

describe('Web Push', () => {
  const keys = generateVAPIDKeys();
  const env = {
    WEB_PUSH_PUBLIC_KEY: keys.publicKey,
    WEB_PUSH_PRIVATE_KEY: keys.privateKey,
    WEB_PUSH_SUBJECT: 'mailto:ops@example.test',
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
    const subscription = {
      endpoint: 'https://fcm.googleapis.com/send/synthetic',
      keys: { p256dh: generateVAPIDKeys().publicKey, auth: randomBytes(16).toString('base64url') },
      ...data,
    };
    const transport = vi.fn().mockResolvedValue(201);

    expect(pushPayload('activity')).toBe('{"v":1,"kind":"activity"}');

    await expect(sendPush(webPushConfig(env)!, subscription, 'activity', transport)).resolves.toBe(201);

    expect(transport).toHaveBeenCalledWith(
      new URL(subscription.endpoint),
      expect.objectContaining({ method: 'POST', body: expect.any(Buffer) }),
    );
    expect(generateRequestDetails).toHaveBeenCalledExactlyOnceWith(
      { endpoint: subscription.endpoint, keys: subscription.keys },
      '{"v":1,"kind":"activity"}',
      expect.objectContaining({ topic: 'activity' }),
    );

    await expect(
      sendPush(webPushConfig(env)!, { ...subscription, endpoint: 'https://example.test' }, 'test', transport),
    ).resolves.toBe(0);

    expect(transport).toHaveBeenCalledTimes(1);
  });
});
