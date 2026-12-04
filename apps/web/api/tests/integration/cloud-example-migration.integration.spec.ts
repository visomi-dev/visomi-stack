import { createOperationId } from '@visomi-stack/shared-db';
import { sql } from 'drizzle-orm';
import { expect, it } from 'vitest';

import { beforePersistenceMigrations, client, mutation, resource } from './support/persistence';

beforePersistenceMigrations(async (pool) => {
  // Match a cluster where the restricted role and login membership survived a schema wipe.
  await pool.query(`
    CREATE ROLE visomi_cloud_example_records NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT;
    GRANT visomi_cloud_example_records TO CURRENT_USER WITH INHERIT FALSE, SET TRUE;
  `);
});

it('restores RLS and Cloud CRUD when migrating with the restricted role already provisioned', async () => {
  await resource.db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL ROLE visomi_cloud_example_records`);

    const result = await tx.execute<{ records: boolean; commands: boolean }>(sql`
      SELECT row_security_active('public.persistence_records') AS records,
        row_security_active('public.persistence_commands') AS commands
    `);

    expect(result.rows).toEqual([{ records: true, commands: true }]);
  });

  const owner = await client();
  const tenants = '/example/cloud/tenants';
  const root = await owner.call(tenants, 'POST', {});

  expect(root.status).toBe(200);
  const workspace = await owner.call(`${tenants}/${root.body.tenantId}/scopes/${root.body.scopeId}/children`, 'POST', {
    kind: 'resource',
  });

  expect(workspace.status).toBe(200);
  const records = `${tenants}/${workspace.body.tenantId}/scopes/${workspace.body.scopeId}/domains/cloud-notes/records`;
  const created = await owner.call(records, 'POST', mutation('Synthetic migrated note'));

  expect(created).toMatchObject({ status: 200, body: { revision: 1 } });
  const record = `${records}/${created.body.id}`;

  await expect(owner.call(record)).resolves.toMatchObject({ status: 200, body: { title: 'Synthetic migrated note' } });

  await expect(
    owner.call(records, 'POST', {
      ...mutation('Synthetic updated note'),
      kind: 'update',
      id: created.body.id,
      expectedRevision: 1,
    }),
  ).resolves.toMatchObject({ status: 200, body: { revision: 2 } });

  await expect(owner.call(record)).resolves.toMatchObject({
    status: 200,
    body: { title: 'Synthetic updated note', revision: 2 },
  });

  await expect(
    owner.call(records, 'POST', {
      kind: 'delete',
      operationId: createOperationId(globalThis.crypto),
      id: created.body.id,
      expectedRevision: 2,
    }),
  ).resolves.toMatchObject({ status: 200 });

  await expect(owner.call(record)).resolves.toMatchObject({ status: 404 });
});
