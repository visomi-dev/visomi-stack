import { resolvePorts } from '@visomi-stack/dev-testing/ports';

import { expect, authTest as test } from './fixtures/http';
import { rpId, marker, session, enroll } from './support/passkey-enrollment';

const origin = `http://127.0.0.1:${resolvePorts().ports.e2eApi}`;

test(
  'exports no credential, session, identity or SQL material after success and a database rejection',
  { tag: '@telemetry' },
  async ({ request, telemetry: telemetryFiles }) => {
    const state = await session(request);
    const enrolled = await enroll(request, state.csrfToken);
    const cookies = await request.storageState();
    const headers = { origin, 'x-csrf-token': enrolled.result.csrfToken };
    const begin = await request.post('/auth/passkeys/registration/options', { headers, data: {} });
    const pending = await begin.json();
    const invalid = enrolled.device.register(pending.options.challenge, origin, rpId);
    const rejected = await request.post('/auth/passkeys/registration/verify', {
      headers,
      data: { challengeId: pending.challengeId, response: invalid, label: marker },
    });
    const rejectedBody = await rejected.json();
    const requestId = rejected.headers()['x-request-id'];

    expect(rejected.status()).toBe(503);
    expect(rejectedBody).toEqual({ error: 'authentication_unavailable' });

    await expect
      .poll(async () => {
        const telemetry = await telemetryFiles.read();
        const log = telemetry.logs.find((entry) => entry.requestId === requestId);

        return telemetry.spans.some((span) => (span.context as { spanId: string }).spanId === log?.spanId);
      })
      .toBe(true);

    const telemetry = await telemetryFiles.read();
    const serialized = JSON.stringify(telemetry);

    for (const sensitive of [
      marker,
      state.csrfToken,
      enrolled.result.csrfToken,
      enrolled.result.user.id,
      enrolled.device.id,
      enrolled.response.response.attestationObject,
      invalid.response.attestationObject,
      cookies.cookies[0].value,
    ]) {
      expect(serialized).not.toContain(sensitive);
    }
  },
);
