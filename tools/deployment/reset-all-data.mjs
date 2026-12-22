import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { S3Client, S3Errors } from '@bradenmacdonald/s3-lite-client';
import { is } from 'drizzle-orm';
import { PgTable, getTableConfig } from 'drizzle-orm/pg-core';
import { Redis } from 'ioredis';
import { Pool } from 'pg';

const { schema } = createRequire(import.meta.url)('../../libs/backend/db/src/index.ts');

const retainedTables = ['drizzle.__drizzle_migrations', 'public.blog_posts'];
const prefix = 'vault-backups/';
const fixtureBucket = 'visomi-test-vault-backups';
const fixtureDatabase = '/visomi_auth_test';
const hostedBucketOrigin = 'https://t3.storageapi.dev';

class ResetError extends Error {}

function refuse(message) {
  throw new ResetError(message);
}

const tableName = ({ namespace, name }) => `${namespace}.${name}`;
const isRetained = (table) => retainedTables.includes(tableName(table));

const schemaTables = Object.values(schema)
  .filter((value) => is(value, PgTable))
  .map((table) => {
    const { name, schema: namespace = 'public' } = getTableConfig(table);

    return `${namespace}.${name}`;
  })
  .toSorted();

export const wipeTables = schemaTables.filter((name) => !retainedTables.includes(name));

export function classifyTables(tables) {
  const names = tables.map(tableName);
  const expected = new Set([...retainedTables, ...wipeTables]);
  const unknown = names.filter((name) => !expected.has(name));
  const missing = [...expected].filter((name) => !names.includes(name));

  if (!wipeTables.length || unknown.length || missing.length || tables.some(({ kind }) => kind !== 'r')) {
    refuse(
      `Database inventory refused. Unknown tables: ${JSON.stringify(unknown)}. Missing tables: ${JSON.stringify(missing)}. All targets must be ordinary tables.`,
    );
  }

  return tables.filter((table) => !isRetained(table));
}

function readUrl(value, protocols) {
  const url = URL.parse(value ?? '');

  if (!url || !protocols.includes(url.protocol) || !url.hostname || url.search || url.hash) {
    refuse('Invalid storage connection settings.');
  }

  return url;
}

function requireMatchingEnvironment(mode, pg, redis) {
  if (mode === 'test') {
    if (
      [pg, redis].some((url) => url.hostname !== '127.0.0.1' || !url.port) ||
      pg.pathname !== fixtureDatabase ||
      pg.username !== 'visomi_test'
    ) {
      refuse('Test mode requires the isolated Compose storage fixtures.');
    }

    return;
  }

  if (
    mode !== 'production' ||
    pg.pathname !== '/railway' ||
    pg.username === 'visomi_test' ||
    [pg, redis].some(
      (url) => !url.hostname.endsWith('.railway.internal') || /(?:^|[.-])test(?:[.-]|$)/.test(url.hostname),
    ) ||
    !redis.password
  ) {
    refuse('Production mode requires the expected private Stack storage targets.');
  }
}

function readBackupTarget(environment) {
  const endpoint = readUrl(environment.PRIVATE_S3_ENDPOINT, ['https:', 'http:']);
  const bucket = environment.PRIVATE_S3_BUCKET ?? '';
  const accessKey = environment.PRIVATE_S3_ACCESS_KEY;
  const secretKey = environment.PRIVATE_S3_SECRET_KEY;

  if (
    endpoint.href !== `${endpoint.origin}/` ||
    !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket) ||
    ![accessKey, secretKey].every(Boolean)
  ) {
    refuse('Invalid storage connection settings.');
  }

  if (environment.NODE_ENV === 'test') {
    if (
      endpoint.protocol !== 'http:' ||
      endpoint.hostname !== '127.0.0.1' ||
      !endpoint.port ||
      bucket !== fixtureBucket ||
      accessKey !== 'visomi_s3_test'
    ) {
      refuse('Test mode requires the isolated Compose storage fixtures.');
    }
  } else if (
    endpoint.origin !== hostedBucketOrigin ||
    !/^vault-backups-[a-z0-9]+$/.test(bucket) ||
    accessKey === 'visomi_s3_test'
  ) {
    refuse('Production mode requires the expected private Stack storage targets.');
  }

  return { endpoint, bucket, accessKey, secretKey };
}

export function readTargets(environment, skipBucket = false) {
  const pg = readUrl(environment.DATABASE_URL, ['postgresql:', 'postgres:']);
  const redis = readUrl(environment.REALTIME_REDIS_URL, ['redis:', 'rediss:']);
  const redisDb = Number(redis.pathname.slice(1));

  if (!pg.username || !pg.password || !/^(?:\/(?:0|[1-9]\d*)?)?$/.test(redis.pathname) || redisDb > 2_147_483_647) {
    refuse('Invalid storage connection settings.');
  }

  requireMatchingEnvironment(environment.NODE_ENV, pg, redis);

  const backup = skipBucket ? undefined : readBackupTarget(environment);
  const postgresName = `${pg.host}${pg.pathname}`;
  const redisName = `${redis.host}/${redisDb}`;
  const confirmation = ['RESET', postgresName, redisName, ...(backup ? [backup.bucket] : [])].join(' ');

  return { pg, redis, redisDb, backup, confirmation, postgresName, redisName };
}

export function readResetOptions(args, environment) {
  const { values } = parseArgs({
    args,
    options: { apply: { type: 'boolean' }, confirm: { type: 'string' }, 'skip-bucket': { type: 'boolean' } },
  });
  const targets = readTargets(environment, values['skip-bucket']);

  if ((values.apply || values.confirm !== undefined) && (!values.apply || values.confirm !== targets.confirmation)) {
    refuse('Reset requires --apply and the exact --confirm token printed by dry-run.');
  }

  return { targets, apply: values.apply === true };
}

const identifier = (name) => `"${name.replaceAll('"', '""')}"`;
const qualified = ({ namespace, name }) => `${identifier(namespace)}.${identifier(name)}`;

async function inventory(db) {
  const { rows } = await db.query(`
    SELECT c.oid, n.nspname AS namespace, c.relname AS name, c.relkind AS kind
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind IN ('r', 'p', 'f', 'm')
      AND n.nspname NOT IN ('pg_catalog', 'information_schema')
      AND NOT starts_with(n.nspname, 'pg_toast')
      AND NOT starts_with(n.nspname, 'pg_temp_')
    ORDER BY n.nspname, c.relname
  `);

  return rows;
}

async function verifyTruncate(db, tables) {
  const oids = tables.map(({ oid }) => oid);
  const {
    rows: [{ unexpected, triggers }],
  } = await db.query(
    `
    SELECT EXISTS (
      SELECT FROM pg_catalog.pg_constraint
      WHERE contype = 'f' AND confrelid = ANY($1::oid[]) AND conrelid <> ALL($1::oid[])
      UNION ALL
      SELECT FROM pg_catalog.pg_inherits
      WHERE inhparent = ANY($1::oid[]) AND inhrelid <> ALL($1::oid[])
    ) AS unexpected,
    EXISTS (
      SELECT FROM pg_catalog.pg_trigger
      WHERE tgrelid = ANY($1::oid[]) AND (tgtype & 32) <> 0
    ) AS triggers
  `,
    [oids],
  );

  if (unexpected) {
    refuse('A table outside the wipe inventory would be truncated by CASCADE.');
  }

  if (triggers) {
    refuse('A table in the wipe inventory has a TRUNCATE trigger.');
  }
}

async function countRows(db, tables) {
  const counts = [];

  for (const table of tables) {
    const {
      rows: [{ count }],
    } = await db.query(`SELECT count(*) FROM ONLY ${qualified(table)}`);

    counts.push({ table: tableName(table), count, retained: isRetained(table) });
  }

  return counts;
}

export function printPlan(tables, keys, objects, targets, emit) {
  emit(`Postgres ${targets.postgresName}`);

  for (const { table, count, retained } of tables) {
    emit(`${JSON.stringify(table)}: ${count} rows${retained ? ' (retained)' : ''}`);
  }

  emit(`Redis ${targets.redisName}: ${keys} keys`);

  if (targets.backup) {
    emit(`Backup bucket ${targets.backup.bucket}/${prefix}: ${objects} objects`);
  }

  emit(`Confirmation token: ${targets.confirmation}`);
}

async function postgresReset(db, apply) {
  await db.query(apply ? 'BEGIN ISOLATION LEVEL READ COMMITTED' : 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');

  try {
    await db.query("SET LOCAL lock_timeout = '10s'");

    await db.query('SET LOCAL row_security = off');

    const catalog = await inventory(db);
    const tables = classifyTables(catalog);
    const names = tables.map((table) => `ONLY ${qualified(table)}`).join(', ');
    let counts = [];

    if (apply) {
      await db.query(`LOCK TABLE ${names} IN ACCESS EXCLUSIVE MODE`);

      const locked = await inventory(db);
      const verified = classifyTables(locked);

      if (JSON.stringify(locked) !== JSON.stringify(catalog)) {
        refuse('Database inventory changed during the reset.');
      }

      // The locks block new foreign keys, inheritance links and TRUNCATE triggers on the wipe tables.
      await verifyTruncate(db, verified);

      await db.query(`TRUNCATE ${names} RESTART IDENTITY CASCADE`);
    } else {
      await verifyTruncate(db, tables);

      const inspected = await countRows(db, catalog);

      counts = inspected;
    }

    await db.query('COMMIT');

    return counts;
  } catch (error) {
    await db.query('ROLLBACK').catch(() => undefined);

    throw error;
  }
}

async function countObjects(objects) {
  let count = 0;

  for await (const object of objects.listObjects({ prefix, pageSize: 100 })) {
    requireBackupKey(object.key);
    count++;
  }

  return count;
}

function requireBackupKey(key) {
  if (
    typeof key !== 'string' ||
    !key.startsWith(prefix) ||
    key.includes('?') ||
    key.split('/').some((part) => part === '.' || part === '..')
  ) {
    refuse('Object storage returned a key that cannot be deleted safely under the reset prefix.');
  }
}

async function verifyUnversioned(objects, hosted) {
  const request = objects.makeRequest({
    method: 'GET',
    objectName: '',
    query: { versioning: '' },
    statusCode: 200,
    returnBody: true,
  });
  const response = await request.catch((error) => {
    // Railway Buckets do not support versioning. Other failures still stop the reset.
    if (
      hosted &&
      error instanceof S3Errors.ServerError &&
      error.statusCode === 501 &&
      error.code === 'NotImplemented'
    ) {
      return undefined;
    }

    throw error;
  });

  if (!response) {
    return;
  }

  const config = await response.text();

  if (
    !/^\s*(?:<\?xml[^>]*\?>\s*)?<VersioningConfiguration(?:\s[^>]*)?(?:\/\s*>|>\s*<\/VersioningConfiguration>)\s*$/.test(
      config,
    )
  ) {
    refuse('The backup bucket must report that versioning has never been enabled.');
  }
}

async function deleteBackupObject(objects, backup, key) {
  const hosted = backup.endpoint.origin === hostedBucketOrigin;
  const signed = await objects.getPresignedUrl('DELETE', key, { expirySeconds: 15 });
  const destination = new URL(signed);
  const origin = hosted ? `https://${backup.bucket}.${backup.endpoint.hostname}` : backup.endpoint.origin;
  const path = key.split('/').map(encodeURIComponent).join('/');
  const expectedPath = hosted ? `/${path}` : `/${backup.bucket}/${path}`;

  if (destination.origin !== origin || destination.pathname !== expectedPath) {
    refuse('Object storage returned a delete destination outside the reset prefix.');
  }

  const response = await fetch(destination, {
    method: 'DELETE',
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  });

  await response.body?.cancel();

  if (response.status !== 204) {
    refuse('Object storage rejected a backup deletion.');
  }
}

async function deleteObjects(objects, backup, planned) {
  let deleted = 0;

  // Restart listing at the prefix after each page so deletions cannot invalidate continuation tokens.
  while (deleted < planned) {
    const keys = [];

    for await (const entry of objects.listObjects({ prefix, pageSize: 100, maxResults: 100 })) {
      requireBackupKey(entry.key);
      keys.push(entry.key);
    }

    if (!keys.length || keys.length + deleted > planned) {
      refuse('The backup prefix changed after inspection. Keep writers stopped before retrying.');
    }

    for (const key of keys) {
      await deleteBackupObject(objects, backup, key);

      deleted++;
    }
  }

  const remaining = await countObjects(objects);

  if (remaining !== 0) {
    refuse('The backup prefix changed during deletion. Keep writers stopped before retrying.');
  }

  return deleted;
}

async function flushRedis(redis, db) {
  await redis.flushdb('SYNC');

  const remaining = await redis.dbsize();

  if (remaining !== 0) {
    refuse(`Redis DB ${db} refilled during the reset. Keep writers stopped before retrying.`);
  }
}

async function inspectBackups(backup) {
  if (!backup) {
    return undefined;
  }

  const hosted = backup.endpoint.origin === hostedBucketOrigin;
  const objects = new S3Client({
    endPoint: backup.endpoint.origin,
    pathStyle: !hosted,
    region: hosted ? 'auto' : 'us-east-1',
    bucket: backup.bucket,
    accessKey: backup.accessKey,
    secretKey: backup.secretKey,
  });

  await verifyUnversioned(objects, hosted);

  const count = await countObjects(objects);

  return { objects, count };
}

async function run(args, environment, emit = console.log) {
  const { targets, apply } = readResetOptions(args, environment);

  emit(apply ? 'Apply reset. Keep the gateway and all other writers stopped.' : 'Dry-run. Storage is read-only.');
  const pool = new Pool({ connectionString: targets.pg.href, max: 1, connectionTimeoutMillis: 10_000 });
  const redis = new Redis(targets.redis.href, {
    lazyConnect: true,
    connectTimeout: 10_000,
    commandTimeout: 15_000,
    retryStrategy: () => null,
  });

  redis.on('error', () => undefined);
  pool.on('error', () => undefined);
  let stage = 'preflight';

  try {
    const db = await pool.connect();

    try {
      const tables = await postgresReset(db, false);

      await redis.connect();

      const cluster = await redis.info('cluster');

      if (!/^cluster_enabled:0\r?$/m.test(cluster)) {
        refuse('Reset requires a standalone, dedicated Redis database.');
      }

      // ioredis can continue on DB 0 if automatic selection fails.
      await redis.select(targets.redisDb);

      const keys = await redis.dbsize();

      const backups = await inspectBackups(targets.backup);

      printPlan(tables, keys, backups?.count, targets, emit);

      if (!apply) {
        return;
      }

      stage = 'Postgres';

      await postgresReset(db, true);

      emit(`Postgres: truncated ${wipeTables.length} tables. Schema, migration journal, and blog posts retained.`);

      stage = 'Redis';

      await flushRedis(redis, targets.redisDb);

      emit(`Redis: cleared DB ${targets.redisDb} (inspected ${keys} keys).`);

      if (backups) {
        stage = 'backup bucket';
        const deleted = await deleteObjects(backups.objects, targets.backup, backups.count);

        emit(`Backup bucket: deleted ${deleted} objects.`);
      }
    } finally {
      db.release();
    }
  } catch (error) {
    if (error instanceof ResetError) {
      emit(error.message);
    }

    refuse(`Reset stopped during ${stage}. Earlier completed stages remain applied.`);
  } finally {
    redis.disconnect();

    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void run(process.argv.slice(2), process.env).catch((error) => {
    process.stderr.write(
      `${error instanceof ResetError ? error.message : 'Invalid reset arguments or configuration.'}\n`,
    );
    process.exitCode = 1;
  });
}
