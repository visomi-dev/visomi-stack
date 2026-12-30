import { request } from 'node:https';

import { generateRequestDetails } from 'web-push';

import type { WebPushConfig } from './config';
import { pushEndpoint } from './endpoint';

type Subscription = { endpoint: string; keys: { p256dh: string; auth: string } };
type PushRequest = ReturnType<typeof generateRequestDetails>;
type PushTransport = (url: URL, details: PushRequest) => Promise<number>;

export type PushSender = (config: WebPushConfig, subscription: Subscription, kind: string) => Promise<number>;

export function pushPayload(kind: string): string {
  return JSON.stringify({ v: 1, kind });
}

function postPush(url: URL, { method, headers, body }: PushRequest): Promise<number> {
  return new Promise((resolve, reject) => {
    // Use a single HTTPS request with a deadline covering DNS, connection and response headers.
    const outgoing = request(url, { method, headers, agent: false, signal: AbortSignal.timeout(5000) }, (response) => {
      // The HTTPS client sets the parsed status code before invoking the response callback.
      resolve(response.statusCode!);
      response.destroy();
    });

    outgoing.once('error', reject);
    outgoing.end(body);
  });
}

export async function sendPush(
  config: WebPushConfig,
  subscription: Subscription,
  kind: string,
  transport: PushTransport = postPush,
): Promise<number> {
  const url = pushEndpoint(subscription.endpoint);

  if (!url || !/^[a-z][a-z0-9_-]{0,31}$/.test(kind)) {
    return 0;
  }

  return transport(
    url,
    generateRequestDetails({ endpoint: url.href, keys: subscription.keys }, pushPayload(kind), {
      vapidDetails: config,
      TTL: 24 * 60 * 60,
      topic: kind,
      urgency: 'normal',
    }),
  );
}
