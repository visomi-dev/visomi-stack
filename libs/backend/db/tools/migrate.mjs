import { fileURLToPath } from 'node:url';

import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool } from 'pg';

async function run() {
  if (!process.env.DATABASE_URL) {
    throw new Error('database_configuration_invalid');
  }

  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1, connectionTimeoutMillis: 10000 });

  try {
    await migrate(drizzle({ client: pool, logger: false }), {
      migrationsFolder: fileURLToPath(new URL('../src/lib/migrations/', import.meta.url)),
    });
  } finally {
    await pool.end();
  }
}

// Deployment output must never include database connection details or raw SQL errors.
void run().catch((error) => {
  const message =
    error.cause?.code === 'VR001'
      ? 'Cloud RLS migration requires CREATEROLE or a pre-provisioned role with SET TRUE and INHERIT FALSE membership for the migration login.'
      : 'database_migration_failed';

  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
});
