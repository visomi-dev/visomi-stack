import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { test } from 'node:test';

import { ready } from '@serenity-kit/opaque';
import sharedDb from '@visomi-stack/shared-db';
import webDb from '@visomi-stack/web-frontend-db';

import { ApproverPairingCode, RecipientPairingCode } from '../../../../apps/web/vault/src/app/db/example-pairing-code';

// tsx loads these workspace modules as CommonJS, including their star re-exports.
const { deserializeDataEnvelope, serializeDataEnvelope } = sharedDb;
const { WebCryptoCipher } = webDb;

const fixture = (name) =>
  JSON.parse(readFileSync(new URL(`../../../shared/db/fixtures/${name}-v1.json`, import.meta.url), 'utf8'));

const device = fixture('devices');
const proof = { ...device.challenge, proof: device.proof };
const signer = {
  deviceId: proof.deviceId,
  signing: proof.keys.signing,
  membership: fixture('checkpoint').membershipPin,
};

const executable = process.env.VAULT_INTEROP_BINARY;

async function withGo(run) {
  assert.ok(executable, 'VAULT_INTEROP_BINARY must point to the Go test binary');

  const child = spawn(executable, [], { stdio: ['pipe', 'pipe', 'inherit'] });
  const closed = once(child, 'close');
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const replies = lines[Symbol.asyncIterator]();

  const call = async (operation, input, expected = '') => {
    child.stdin.write(`${JSON.stringify({ operation, input })}\n`);
    const reply = await replies.next();

    assert.ok(!reply.done, 'Go test binary exited before responding');

    const { error, output } = JSON.parse(reply.value);

    assert.equal(error, expected);

    return Buffer.from(output ?? '', 'base64');
  };

  let status;

  try {
    await run(call);
  } finally {
    child.stdin.end();
    lines.close();

    const result = await closed;

    status = result;
  }

  assert.deepEqual(status, [0, null]);
}

test('Go recipient and web approver, including wrong code', { timeout: 30_000 }, async () => {
  await ready;

  await withGo(async (call) => {
    const start = await call('pairing-start', { code: '00123456' });
    const { code, request } = JSON.parse(start);
    const approver = new ApproverPairingCode(code);
    const answer = await approver.start(crypto, proof, request, signer);
    const finished = await call('pairing-finish', { proof, signer: answer.signer, message: answer.loginResponse });
    const final = JSON.parse(finished);

    approver.finish(final);

    await call('pairing-finish', { proof, signer, message: answer.loginResponse }, 'corrupt');

    const nextStart = await call('pairing-start', { code });
    const next = JSON.parse(nextStart);
    const wrong = new ApproverPairingCode('00123457');
    const bad = await wrong.start(crypto, proof, next.request, signer);

    await call('pairing-finish', { proof, signer: bad.signer, message: bad.loginResponse }, 'corrupt');

    wrong.clear();
  });
});

test('Web recipient and Go approver, including wrong code', { timeout: 30_000 }, async () => {
  await ready;

  await withGo(async (call) => {
    const recipient = await RecipientPairingCode.start(crypto, new AbortController().signal);
    const responseBytes = await call('pairing-answer', { code: recipient.code, proof, signer, message: recipient.r1 });
    const response = JSON.parse(responseBytes);
    const final = await recipient.finish(proof, { signer, loginResponse: response });

    await call('pairing-confirm', { message: final });

    await call('pairing-confirm', { message: final }, 'corrupt');

    const next = await RecipientPairingCode.start(crypto, new AbortController().signal);
    const code = String((Number(next.code) + 1) % 100_000_000).padStart(8, '0');
    const badResponse = await call('pairing-answer', { code, proof, signer, message: next.r1 });
    const bad = JSON.parse(badResponse);

    await assert.rejects(next.finish(proof, { signer, loginResponse: bad }), { message: 'corrupt' });

    await call('pairing-clear', {});
  });
});

test('Go and web seal and open each other’s vault envelopes', { timeout: 30_000 }, async () => {
  await withGo(async (call) => {
    const {
      data: { context },
      dataKeyHex,
      plaintextHex,
    } = fixture('crypto');
    const rawKey = Buffer.from(dataKeyHex, 'hex');
    const clear = Buffer.from(plaintextHex, 'hex');
    const key = rawKey.toString('base64url');
    const cipher = new WebCryptoCipher(crypto);
    const webKey = await cipher.importDataKey(rawKey);

    const goWire = await call('seal', { key, context, plaintext: clear.toString('base64url') });
    const goEnvelope = deserializeDataEnvelope(goWire.toString('utf8'));

    const webPlaintext = await cipher.open(webKey, context, goEnvelope);

    assert.deepEqual(Buffer.from(webPlaintext), clear);

    const webEnvelope = await cipher.seal(webKey, context, clear);
    const webWire = serializeDataEnvelope(webEnvelope);

    const goSerialized = await call('deserialize', { envelope: webWire });
    const goPlaintext = await call('open', { key, context, envelope: webEnvelope });

    assert.equal(goSerialized.toString('utf8'), webWire);
    assert.deepEqual(goPlaintext, clear);
  });
});
