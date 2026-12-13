import { execFile } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { Pool } from 'pg';
import { expect, it } from 'vitest';

import { testPostgres } from './postgres';

const execute = promisify(execFile);
const script = fileURLToPath(new URL('../../../../../libs/backend/db/tools/migrate.mjs', import.meta.url));
const migrationDirectory = new URL('../../../../../libs/backend/db/src/lib/migrations/', import.meta.url);

// Cold Compose startup and teardown share the timeout with the migration subprocesses.
it('rebuilds the schema with the Cloud role present and can apply Cloud RLS over existing policies', async ({
  signal,
}) => {
  const database = await testPostgres(undefined, 'web-api', signal, { applyMigrations: false });
  const pool = new Pool({ connectionString: database.url });

  try {
    const migrations = await readdir(migrationDirectory, { withFileTypes: true });
    const names = migrations
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();

    // Recreate the role and membership that survive a schema wipe.
    await pool.query(`
      CREATE ROLE visomi_cloud_example_records NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT;
      GRANT visomi_cloud_example_records TO CURRENT_USER WITH INHERIT FALSE, SET TRUE;
    `);

    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt === 1) {
        // Leave the installed grants and policies in place to simulate the old manual setup.
        const removed = await pool.query(
          "DELETE FROM drizzle.__drizzle_migrations WHERE name LIKE '%cloud-example-rls'",
        );

        expect(removed.rowCount).toBe(1);
      }

      const result = await execute(process.execPath, [script], {
        signal,
        env: { ...process.env, DATABASE_URL: database.url },
      });

      expect(result.stderr).toBe('');
      const tables = await pool.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public'");

      expect(tables.rows.map((row) => row.tablename)).toEqual(
        expect.arrayContaining([
          'auth_users',
          'auth_sessions',
          'auth_credentials',
          'auth_flows',
          'persistence_tenants',
          'persistence_records',
          'persistence_grants',
          'cloud_share_links',
          'vault_backup_staging',
          'vault_key_membership',
          'site_visit_days',
          'blog_posts',
        ]),
      );
      const history = await pool.query<{ name: string }>('SELECT name FROM drizzle.__drizzle_migrations ORDER BY id');

      expect(history.rows.map(({ name }) => name).sort()).toEqual(names);
      const enforced = await pool.query(`
        SELECT relname, relrowsecurity, relforcerowsecurity,
          has_table_privilege('visomi_cloud_example_records', oid, 'SELECT') AS can_read
        FROM pg_class
        WHERE oid IN ('public.persistence_records'::regclass, 'public.persistence_commands'::regclass)
        ORDER BY relname
      `);

      expect(enforced.rows).toEqual([
        { relname: 'persistence_commands', relrowsecurity: true, relforcerowsecurity: true, can_read: true },
        { relname: 'persistence_records', relrowsecurity: true, relforcerowsecurity: true, can_read: true },
      ]);
      const legacyColumns = await pool.query(`
        select column_name from information_schema.columns
        where table_schema = 'public' and table_name = 'vault_key_devices' and column_name in ('challenge', 'delivery')
      `);

      expect(legacyColumns.rows).toEqual([]);
      const backupFlags = await pool.query(`
        select column_name, column_default, is_nullable from information_schema.columns
        where table_schema = 'public' and table_name = 'persistence_scopes' and column_name in ('deleting_backup', 'object_backup')
        order by column_name
      `);

      expect(backupFlags.rows).toEqual([
        { column_name: 'deleting_backup', column_default: 'false', is_nullable: 'NO' },
        { column_name: 'object_backup', column_default: 'false', is_nullable: 'NO' },
      ]);
    }
  } finally {
    await pool.end();

    await database.stop();
  }
}, 120_000);

it('accepts administrator-provisioned membership and preserves legacy writes for an unprivileged table owner', async ({
  signal,
}) => {
  const database = await testPostgres(undefined, 'web-api', signal, { applyMigrations: false });
  const pool = new Pool({ connectionString: database.url });

  try {
    await pool.query(`
      DROP SCHEMA public;
      CREATE ROLE limited_migration LOGIN PASSWORD 'synthetic-migration-password';
      ALTER DATABASE visomi_auth_test OWNER TO limited_migration;
      CREATE SCHEMA public AUTHORIZATION limited_migration;
    `);

    const url = new URL(database.url);

    url.username = 'limited_migration';
    url.password = 'synthetic-migration-password';
    const options = { signal, env: { ...process.env, DATABASE_URL: url.toString() } };

    await expect(execute(process.execPath, [script], options)).rejects.toMatchObject({
      code: 1,
      stdout: '',
      stderr:
        'Cloud RLS migration requires CREATEROLE or a pre-provisioned role with SET TRUE and INHERIT FALSE membership for the migration login.\n',
    });

    await pool.query(`
      CREATE ROLE visomi_cloud_example_records NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT;
      GRANT visomi_cloud_example_records TO limited_migration WITH INHERIT FALSE, SET TRUE;
    `);

    await expect(execute(process.execPath, [script], options)).resolves.toMatchObject({ stderr: '' });

    const owner = new Pool({ connectionString: url.toString() });

    try {
      const active = await owner.query(`
        SELECT row_security_active('public.persistence_records') AS records,
          row_security_active('public.persistence_commands') AS commands
      `);

      expect(active.rows).toEqual([{ records: true, commands: true }]);

      await owner.query(`
        DO $$
        DECLARE fixture_id uuid := gen_random_uuid();
        BEGIN
          INSERT INTO auth_users (id, email) VALUES (fixture_id, 'legacy-owner@example.test');
          INSERT INTO persistence_tenants (id, product, policy_hash) VALUES (fixture_id, 'synthetic', 'synthetic');
          INSERT INTO persistence_scopes (id, tenant_id, kind) VALUES (fixture_id, fixture_id, 'tenant');
          INSERT INTO persistence_memberships (tenant_id, user_id) VALUES (fixture_id, fixture_id);
          INSERT INTO persistence_records (id, tenant_id, scope_id, domain, owner_id, audience, title, body, revision)
            VALUES (fixture_id, fixture_id, fixture_id, 'operations', fixture_id, 'owner', 'Synthetic note', '', 1);
          INSERT INTO persistence_commands (tenant_id, scope_id, domain, user_id, operation_id, fingerprint, result)
            VALUES (fixture_id, fixture_id, 'operations', fixture_id, fixture_id, 'synthetic', '{}');
        END;
        $$;
      `);

      await expect(
        owner.query("UPDATE persistence_records SET revision = 2 WHERE domain = 'operations'"),
      ).resolves.toMatchObject({ rowCount: 1 });

      await expect(owner.query("DELETE FROM persistence_commands WHERE domain = 'operations'")).resolves.toMatchObject({
        rowCount: 1,
      });
    } finally {
      await owner.end();
    }
  } finally {
    await pool.end();

    await database.stop();
  }
}, 120_000);

it('fails with a controlled message when configuration is absent or unreachable', async () => {
  for (const url of ['', 'postgresql://synthetic:synthetic-private-password@127.0.0.1:1/unused']) {
    await expect(
      execute(process.execPath, [script], { env: { ...process.env, DATABASE_URL: url } }),
    ).rejects.toMatchObject({ code: 1, stdout: '', stderr: 'database_migration_failed\n' });
  }
});
