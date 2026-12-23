import { createCipheriv, createHash, hkdfSync } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';

// Independent public synthetic reference: no import from the implementation under test.
const referenceKey = Buffer.alloc(32, 7);
const secret = Buffer.alloc(32, 9);
const salt = Buffer.alloc(32, 3);
const referenceNonce = Buffer.alloc(12, 5);
const scope = {
  kind: 'resource',
  tenantId: '11111111-1111-4111-8111-111111111111',
  groupId: null,
  resourceId: '22222222-2222-4222-8222-222222222222',
};
const domain = { product: 'visomi-stack', domain: 'private-resources', scope, generation: 1 };
const referenceContext = {
  key: domain,
  target: scope,
  objectId: '33333333-3333-4333-8333-333333333333',
  schemaVersion: 1,
  revision: 1,
  kind: 'record',
  previousCheckpoint: null,
};
const wrapping = {
  key: domain,
  ownerId: '44444444-4444-4444-8444-444444444444',
  deviceId: '55555555-5555-4555-8555-555555555555',
  method: 'passkey-prf',
  methodId: 'AQ',
  origin: 'https://synthetic.example.test',
};
const scopeTuple = (value) => [value.kind, value.tenantId, value.groupId ?? null, value.resourceId ?? null];

function dataAad(context) {
  return JSON.stringify([
    'visomi.data',
    1,
    'A256GCM',
    context.key.product,
    context.key.domain,
    scopeTuple(context.key.scope),
    scopeTuple(context.target),
    context.key.generation,
    context.objectId,
    context.schemaVersion,
    context.revision,
    context.kind,
    context.previousCheckpoint,
  ]);
}

const referenceAad = dataAad(referenceContext);
const wrapAad = JSON.stringify([
  'visomi.wrap',
  1,
  'A256GCM',
  'HKDF-SHA-256',
  domain.product,
  domain.domain,
  scopeTuple(scope),
  1,
  wrapping.ownerId,
  wrapping.deviceId,
  'passkey-prf',
  'AQ',
  wrapping.origin,
]);
const wrappingKey = Buffer.from(hkdfSync('sha256', secret, salt, Buffer.from(wrapAad), 32));
const referencePlaintext = Buffer.from('Synthetic public vector ☃', 'utf8');

function encrypt(keyBytes, aadText, value, iv) {
  const cipher = createCipheriv('aes-256-gcm', keyBytes, iv);

  cipher.setAAD(Buffer.from(aadText, 'utf8'));

  return Buffer.concat([cipher.update(value), cipher.final(), cipher.getAuthTag()]).toString('base64url');
}

const fixture = {
  status: 'synthetic-reference-not-security-approval',
  reference: 'Node crypto createCipheriv and hkdfSync; native clients not yet executed',
  dataKeyHex: referenceKey.toString('hex'),
  secretHex: secret.toString('hex'),
  plaintextHex: referencePlaintext.toString('hex'),
  dataAad: referenceAad,
  wrappingAad: wrapAad,
  derivedWrappingKeyHex: wrappingKey.toString('hex'),
  data: {
    format: 'visomi.data',
    version: 1,
    algorithm: 'A256GCM',
    context: referenceContext,
    nonce: referenceNonce.toString('base64url'),
    ciphertext: encrypt(referenceKey, referenceAad, referencePlaintext, referenceNonce),
  },
  wrapped: {
    format: 'visomi.wrap',
    version: 1,
    algorithm: 'A256GCM',
    kdf: 'HKDF-SHA-256',
    context: wrapping,
    salt: salt.toString('base64url'),
    nonce: referenceNonce.toString('base64url'),
    ciphertext: encrypt(wrappingKey, wrapAad, referenceKey, referenceNonce),
  },
};

const tenant = { kind: 'tenant', tenantId: scope.tenantId };
const group = { ...tenant, kind: 'group', groupId: '77777777-7777-4777-8777-777777777777' };
const resource = { ...group, kind: 'resource', resourceId: scope.resourceId };
const sibling = { ...resource, resourceId: '88888888-8888-4888-8888-888888888888' };
const keyByte = { tenant: 21, group: 22, resource: 23 };

const matrix = [
  ['tenant-to-tenant', tenant, tenant, 'record'],
  ['tenant-to-group', tenant, group, 'event'],
  ['tenant-to-resource', tenant, resource, 'snapshot'],
  ['group-to-group', group, group, 'record'],
  ['group-to-resource', group, resource, 'event'],
  ['group-to-sibling', group, sibling, 'event'],
  ['resource-to-resource', resource, resource, 'tombstone'],
].map(([id, keyScope, target, kind], index) => {
  const context = {
    key: { ...domain, scope: keyScope },
    target,
    objectId: '99999999-9999-4999-8999-999999999999',
    schemaVersion: 1,
    revision: 1,
    kind,
    previousCheckpoint: kind === 'event' ? Buffer.alloc(32, 42).toString('base64url') : null,
  };
  const aad = dataAad(context);
  const key = Buffer.alloc(32, keyByte[keyScope.kind]);
  const plaintext = kind === 'tombstone' ? Buffer.alloc(0) : Buffer.from(`Synthetic ${id} ☃`, 'utf8');
  const nonce = Buffer.alloc(12, index + 16);
  const serialized = JSON.stringify({
    format: 'visomi.data',
    version: 1,
    algorithm: 'A256GCM',
    context,
    nonce: nonce.toString('base64url'),
    ciphertext: encrypt(key, aad, plaintext, nonce),
  });

  return { id, dataKeyHex: key.toString('hex'), plaintextHex: plaintext.toString('hex'), aad, serialized };
});

const fixturePath = (name) => new URL(`../../../../shared/db/fixtures/${name}.json`, import.meta.url);
const readFixture = async (name) => {
  const contents = await readFile(fixturePath(name), 'utf8');

  return JSON.parse(contents);
};
const writeFixture = (name, value) => writeFile(fixturePath(name), `${JSON.stringify(value, null, 2)}\n`);

function flipBit(encoded, index) {
  const bytes = Buffer.from(encoded, 'base64url');

  bytes[index < 0 ? bytes.length + index : index] ^= 1;

  return bytes.toString('base64url');
}

async function generateSync() {
  const sync = await readFixture('sync-v1');
  const { events } = sync;
  const checkpoints = new Map([[null, null]]);
  const updateCheckpoint = (event) => {
    const { cursor, previousCheckpoint, envelope, checkpoint } = event;
    const message = JSON.stringify(['visomi.sync-checkpoint', 1, cursor, previousCheckpoint, JSON.stringify(envelope)]);

    event.checkpoint = createHash('sha256').update(message).digest('base64url');
    checkpoints.set(checkpoint, event.checkpoint);
  };

  for (const [name, plaintext] of [
    ['first', 'Synthetic offline sync record'],
    ['deleted', ''],
    ['rotated', 'Synthetic generation two record'],
  ]) {
    const event = events[name];
    const { envelope } = event;
    const { context, nonce } = envelope;
    const rawKey = Buffer.from(sync.dataKeys[context.key.generation], 'hex');

    event.previousCheckpoint = checkpoints.get(event.previousCheckpoint);
    context.previousCheckpoint = event.previousCheckpoint;
    context.key.product = domain.product;
    envelope.ciphertext = encrypt(rawKey, dataAad(context), Buffer.from(plaintext), Buffer.from(nonce, 'base64url'));
    updateCheckpoint(event);
  }

  const wrongTag = events['wrong-tag'];

  wrongTag.previousCheckpoint = events.deleted.previousCheckpoint;
  wrongTag.envelope = { ...events.deleted.envelope, ciphertext: flipBit(events.deleted.envelope.ciphertext, 0) };
  updateCheckpoint(wrongTag);

  events['wrong-hash'].previousCheckpoint = events.deleted.previousCheckpoint;
  events['wrong-hash'].envelope = events.deleted.envelope;

  const updateHead = (head) => {
    head.checkpoint = checkpoints.get(head.checkpoint);
  };

  for (const pin of Object.values(sync.pins)) {
    updateHead(pin);
  }

  for (const request of Object.values(sync.requests)) {
    request.authorization.key.product = domain.product;
    updateHead(request.head);
  }

  const { request, response: receipt } = sync.pushes.create;

  request.authorization.key.product = domain.product;
  request.envelope = events.first.envelope;
  updateHead(request.head);
  updateHead(receipt.body);

  for (const { response } of Object.values(sync.pulls)) {
    if (response.status === 200) {
      updateHead(response.body.head);
    }
  }

  // Refresh body hashes and signatures with device-vectors.mjs --sign-sync after rebuilding these inputs.
  await writeFixture('sync-v1', sync);
}

async function generateNegative() {
  const negative = await readFixture('negative-v1');
  const devices = await readFixture('devices-v1');
  const data = Object.fromEntries(matrix.map(({ id, serialized }) => [id, JSON.parse(serialized)]));

  for (const { id, base, overrides } of negative.data) {
    if (overrides?.context) {
      overrides.context.key.product = domain.product;
    }

    const { ciphertext } = data[base];

    if (id === 'tampered-ciphertext') {
      overrides.ciphertext = flipBit(ciphertext, 0);
    } else if (id === 'tampered-tag') {
      overrides.ciphertext = flipBit(ciphertext, -1);
    } else if (id === 'nonzero-unused-base64url-bits') {
      const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

      overrides.ciphertext = ciphertext.slice(0, -1) + alphabet[alphabet.indexOf(ciphertext.at(-1)) + 1];
    }
  }

  negative.wraps.find(({ id }) => id === 'tampered-wrapper-tag').overrides.ciphertext = flipBit(
    fixture.wrapped.ciphertext,
    -1,
  );
  negative.deliveries.find(({ id }) => id === 'tampered-oaep-ciphertext').overrides.ciphertext = flipBit(
    devices.delivery.ciphertext,
    -1,
  );
  negative.deliveries.find(({ id }) => id === 'padded-oaep-ciphertext').overrides.ciphertext =
    `${devices.delivery.ciphertext}=`;

  await writeFixture('negative-v1', negative);
}

for (const [name, value] of [
  ['crypto-v1', fixture],
  ['data-matrix-v1', matrix],
]) {
  if (process.argv.includes('--check')) {
    const current = await readFile(fixturePath(name), 'utf8');

    if (current !== `${JSON.stringify(value, null, 2)}\n`) {
      throw new Error(`${name}.json differs from the independent Node reference`);
    }
  } else {
    await writeFixture(name, value);
  }
}

if (process.argv.includes('--sync')) {
  await generateSync();
}

if (process.argv.includes('--negative')) {
  await generateNegative();
}
