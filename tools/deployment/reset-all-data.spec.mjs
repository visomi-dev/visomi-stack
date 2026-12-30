import { deepEqual, equal, throws } from 'node:assert/strict';
import { test } from 'node:test';

import { classifyTables, printPlan, readResetOptions, readTargets, wipeTables } from './reset-all-data.mjs';

const fixtures = {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgresql://visomi_test:synthetic@127.0.0.1:15432/visomi_auth_test',
  REALTIME_REDIS_URL: 'redis://127.0.0.1:16379/0',
  PRIVATE_S3_ENDPOINT: 'http://127.0.0.1:18333',
  PRIVATE_S3_BUCKET: 'visomi-test-vault-backups',
  PRIVATE_S3_ACCESS_KEY: 'visomi_s3_test',
  PRIVATE_S3_SECRET_KEY: 'synthetic',
};

function table(qualified) {
  const [namespace, name] = qualified.split('.');

  return { namespace, name, kind: 'r' };
}

test('classifies every schema table and retains the migration journal and blog', () => {
  const wipe = wipeTables.map(table);
  const retained = ['drizzle.__drizzle_migrations', 'public.blog_posts'].map(table);

  deepEqual(wipeTables, [
    'public.auth_challenges',
    'public.auth_credentials',
    'public.auth_device_approvals',
    'public.auth_federated_identities',
    'public.auth_flows',
    'public.auth_rate_limits',
    'public.auth_recovery_codes',
    'public.auth_sessions',
    'public.auth_totp_enrollments',
    'public.auth_users',
    'public.cloud_share_links',
    'public.notification_push_subscriptions',
    'public.persistence_commands',
    'public.persistence_grants',
    'public.persistence_memberships',
    'public.persistence_records',
    'public.persistence_scopes',
    'public.persistence_tenants',
    'public.site_visit_days',
    'public.vault_backup_reclamation',
    'public.vault_backup_staging',
    'public.vault_key_challenges',
    'public.vault_key_devices',
    'public.vault_key_membership',
    'public.vault_key_scopes',
    'public.vault_opaque_commands',
    'public.vault_opaque_events',
    'public.vault_opaque_streams',
    'public.vault_opaque_units',
    'public.vault_recovery_copies',
  ]);
  deepEqual(classifyTables([...retained, ...wipe]), wipe);
  throws(() => classifyTables([...retained, ...wipe, table('future.users')]), /future\.users/);
  throws(() => classifyTables(wipe), /drizzle\.__drizzle_migrations/);
  throws(() => classifyTables([retained[0], ...wipe]), /Missing tables: \["public\.blog_posts"\]/);
  throws(() => classifyTables([...retained, ...wipe.slice(1)]), /Missing tables/);
  throws(() => classifyTables([...retained, { ...wipe[0], kind: 'p' }, ...wipe.slice(1)]), /ordinary tables/);
});

test('dry-run is the default and apply requires the target-bound token', () => {
  const { confirmation } = readTargets(fixtures);
  const apply = ['--apply', '--confirm', confirmation];

  equal(confirmation, 'RESET 127.0.0.1:15432/visomi_auth_test 127.0.0.1:16379/0 visomi-test-vault-backups');
  equal(readResetOptions([], fixtures).apply, false);
  equal(readResetOptions(apply, fixtures).apply, true);
  throws(() => readResetOptions(['--apply'], fixtures), /exact --confirm token/);
  throws(() => readResetOptions(['--confirm', confirmation], fixtures), /exact --confirm token/);
  throws(
    () => readResetOptions(apply, { ...fixtures, DATABASE_URL: fixtures.DATABASE_URL.replace('15432', '15433') }),
    /exact --confirm token/,
  );
  throws(
    () =>
      readResetOptions(apply, {
        ...fixtures,
        REALTIME_REDIS_URL: fixtures.REALTIME_REDIS_URL.replace('16379', '16380'),
      }),
    /exact --confirm token/,
  );
  const otherRedisDb = { ...fixtures, REALTIME_REDIS_URL: 'redis://127.0.0.1:16379/1' };

  equal(readTargets(otherRedisDb).redisName, '127.0.0.1:16379/1');
  throws(() => readResetOptions(apply, otherRedisDb), /exact --confirm token/);
});

test('skipping the bucket ignores bucket settings and binds the flag to the confirmation', () => {
  const { confirmation } = readTargets(fixtures);
  const skipped = readResetOptions(['--skip-bucket'], { ...fixtures, PRIVATE_S3_ENDPOINT: undefined });
  const token = skipped.targets.confirmation;

  equal(skipped.targets.backup, undefined);
  equal(token, 'RESET 127.0.0.1:15432/visomi_auth_test 127.0.0.1:16379/0');
  equal(readResetOptions(['--skip-bucket', '--apply', '--confirm', token], fixtures).apply, true);
  throws(() => readResetOptions(['--apply', '--confirm', token], fixtures), /exact --confirm token/);
  throws(
    () => readResetOptions(['--skip-bucket', '--apply', '--confirm', confirmation], fixtures),
    /exact --confirm token/,
  );
});

test('prints the dry-run inventory and counts without exposing stored values', () => {
  const lines = [];
  const targets = readTargets(fixtures);

  printPlan(
    [
      { table: 'drizzle.__drizzle_migrations', count: '5', retained: true },
      { table: 'public.auth_users', count: '2', retained: false },
      { table: 'public.blog_posts', count: '1', retained: true },
    ],
    3,
    4,
    targets,
    (line) => lines.push(line),
  );

  deepEqual(lines, [
    'Postgres 127.0.0.1:15432/visomi_auth_test',
    '"drizzle.__drizzle_migrations": 5 rows (retained)',
    '"public.auth_users": 2 rows',
    '"public.blog_posts": 1 rows (retained)',
    'Redis 127.0.0.1:16379/0: 3 keys',
    'Backup bucket visomi-test-vault-backups/vault-backups/: 4 objects',
    `Confirmation token: ${targets.confirmation}`,
  ]);
});

test('rejects mixed environments and redirected connection settings before connecting', () => {
  throws(() => readTargets({ ...fixtures, NODE_ENV: 'production' }), /expected private Stack/);
  throws(
    () => readTargets({ ...fixtures, REALTIME_REDIS_URL: 'redis://remote.example.test:6379' }),
    /isolated Compose/,
  );
  throws(() => readTargets({ ...fixtures, REALTIME_REDIS_URL: 'redis://127.0.0.1:16379/1/2' }), /Invalid storage/);
  throws(
    () => readTargets({ ...fixtures, DATABASE_URL: `${fixtures.DATABASE_URL}?host=wrong.example.test` }),
    /Invalid storage/,
  );
  throws(
    () => readTargets({ ...fixtures, PRIVATE_S3_ENDPOINT: `${fixtures.PRIVATE_S3_ENDPOINT}/wrong` }),
    /Invalid storage/,
  );
});

test('accepts the Stack production target shape and binds its bucket name', () => {
  const hosted = {
    ...fixtures,
    NODE_ENV: 'production',
    DATABASE_URL: 'postgresql://postgres:synthetic@postgres.railway.internal:5432/railway',
    REALTIME_REDIS_URL: 'redis://:synthetic@redis.railway.internal:6379',
    PRIVATE_S3_ENDPOINT: 'https://t3.storageapi.dev',
    PRIVATE_S3_BUCKET: 'vault-backups-synthetic1',
    PRIVATE_S3_ACCESS_KEY: 'synthetic-hosted-key',
  };
  const { confirmation } = readTargets(hosted);

  equal(
    confirmation,
    'RESET postgres.railway.internal:5432/railway redis.railway.internal:6379/0 vault-backups-synthetic1',
  );

  for (const overrides of [
    { PRIVATE_S3_BUCKET: 'private-files-synthetic' },
    { PRIVATE_S3_BUCKET: fixtures.PRIVATE_S3_BUCKET },
    { PRIVATE_S3_ACCESS_KEY: fixtures.PRIVATE_S3_ACCESS_KEY },
    { PRIVATE_S3_ENDPOINT: fixtures.PRIVATE_S3_ENDPOINT },
    { DATABASE_URL: fixtures.DATABASE_URL },
    { REALTIME_REDIS_URL: fixtures.REALTIME_REDIS_URL },
  ]) {
    throws(() => readTargets({ ...hosted, ...overrides }), /expected private Stack/);
  }

  throws(
    () =>
      readResetOptions(['--apply', '--confirm', confirmation], {
        ...hosted,
        PRIVATE_S3_BUCKET: 'vault-backups-other2',
      }),
    /exact --confirm token/,
  );
});
