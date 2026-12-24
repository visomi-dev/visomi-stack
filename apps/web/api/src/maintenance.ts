import {
  createDatabase,
  persistenceSchema,
  type BackupObjects,
  type Database,
  type DatabaseResource,
} from '@visomi-stack/backend-db';
import { syntheticHybridPolicy } from '@visomi-stack/shared-db';
import { initializeObservability } from '@visomi-stack/web-backend-shared';
import { and, asc, eq, gt } from 'drizzle-orm';
import { z } from 'zod';

import packageJson from '../package.json' with { type: 'json' };

import type { AccessTarget } from './access/contracts';
import { scheduledVaultDomains } from './access/scope';
import { Access, ScheduledVaultMaintenanceSkipped } from './access/service';
import { PersistenceMaintenance } from './db/maintenance';
import { createBackupObjects } from './db/s3-backup';

const runMs = 10 * 60_000;
const drainMs = 30_000;
const shutdownMs = 5_000;
const pageSize = 32;
const scopeBatchLimit = 4;
const { scopes, tenants } = persistenceSchema;
const count = z.int().nonnegative();
const countSchema = z.strictObject({
  receipts: count,
  scrubbed: count,
  purged: count,
  events: count,
  tombstones: count,
  challenges: count,
  abandonedObjects: count,
  publishedObjects: count,
});
const summarySchema = z.strictObject({
  completed: z.boolean(),
  workspacesProcessed: count,
  workspacesSkipped: count,
  workspacesFailed: count,
  workspacesWithRemainingWork: count,
  ...countSchema.shape,
});

async function run(
  database: Database,
  objects: BackupObjects,
  summary: z.infer<typeof summarySchema>,
  shouldStop: () => boolean,
) {
  const access = new Access(database, syntheticHybridPolicy);
  const maintenance = new PersistenceMaintenance(access, objects);
  let after: string | undefined;

  while (!shouldStop()) {
    const page = await database
      .select({ tenantId: scopes.tenantId, scopeId: scopes.id })
      .from(scopes)
      .innerJoin(tenants, eq(scopes.tenantId, tenants.id))
      .where(
        and(
          eq(tenants.product, syntheticHybridPolicy.product),
          eq(scopes.kind, 'resource'),
          eq(scopes.objectBackup, true),
          eq(scopes.deletingBackup, false),
          after ? gt(scopes.id, after) : undefined,
        ),
      )
      .orderBy(asc(scopes.id))
      .limit(pageSize);

    for (const target of page) {
      if (shouldStop()) {
        return;
      }

      await runWorkspace(maintenance, target, summary, shouldStop);
    }

    if (page.length < pageSize) {
      summary.completed = !shouldStop();

      return;
    }

    after = page.at(-1)!.scopeId;
  }
}

async function runWorkspace(
  maintenance: PersistenceMaintenance,
  target: AccessTarget,
  summary: z.infer<typeof summarySchema>,
  shouldStop: () => boolean,
) {
  const countNames = countSchema.keyof().options;
  const pending = scheduledVaultDomains.map(({ domain }) => domain);

  try {
    for (let batch = 0; batch < scopeBatchLimit && pending.length && !shouldStop(); batch++) {
      const domain = pending.shift()!;
      const counts: Partial<z.infer<typeof countSchema>> = await maintenance.runScheduledVaultBatch(target, domain, {
        limit: 100,
      });
      let progress = false;

      for (const name of countNames) {
        const total = counts[name] ?? 0;

        summary[name] += total;
        progress ||= total > 0;
      }

      if (!progress) {
        continue;
      }

      pending.push(domain);

      if (batch === scopeBatchLimit - 1) {
        summary.workspacesWithRemainingWork++;
      }
    }

    summary.workspacesProcessed++;
  } catch (error) {
    if (error instanceof ScheduledVaultMaintenanceSkipped) {
      summary.workspacesSkipped++;
    } else {
      summary.workspacesFailed++;
    }
  }
}

function reportSummary(summary: z.infer<typeof summarySchema>) {
  const report = summarySchema.safeParse(summary);

  if (report.success) {
    console.log(JSON.stringify(report.data));
  }

  return report.success && summary.workspacesFailed === 0;
}

async function main() {
  const enabled = process.env.VAULT_MAINTENANCE_ENABLED;

  if (!enabled || enabled === 'false') {
    return;
  }

  const observability = initializeObservability({
    service: 'web-api',
    version: packageJson.version,
    environment: process.env.NODE_ENV,
  });
  const summary = {
    completed: false,
    workspacesProcessed: 0,
    workspacesSkipped: 0,
    workspacesFailed: 0,
    workspacesWithRemainingWork: 0,
    receipts: 0,
    scrubbed: 0,
    purged: 0,
    events: 0,
    tombstones: 0,
    challenges: 0,
    abandonedObjects: 0,
    publishedObjects: 0,
  };
  const deadline = performance.now() + runMs;
  let database: DatabaseResource | undefined;
  let objects: BackupObjects | undefined;
  let stopRequested = false;
  let failed = false;
  let started = false;
  let drain: NodeJS.Timeout | undefined;

  function timeout() {
    observability.event('runtime.failed', 'shutdown_timeout');
    process.exit(1);
  }

  function onSignal() {
    stopRequested = true;
    drain ??= setTimeout(timeout, drainMs);
  }

  const watchdog = setTimeout(timeout, runMs + drainMs);

  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  try {
    if (enabled !== 'true' || !process.env.DATABASE_URL) {
      throw new Error('maintenance_configuration_invalid');
    }

    objects = createBackupObjects(process.env);

    if (!objects) {
      throw new Error('maintenance_configuration_invalid');
    }

    database = createDatabase(process.env.DATABASE_URL, () => {
      failed = true;
      observability.event('runtime.failed');
    });

    await database.pool.query('SELECT 1');

    started = true;
    observability.event('runtime.started');

    await run(database.db, objects, summary, () => stopRequested || performance.now() >= deadline);
  } catch {
    failed = true;
    observability.event('runtime.failed', started ? 'none' : 'startup_failed');
  } finally {
    const shutdown = setTimeout(timeout, shutdownMs);

    try {
      try {
        objects?.close();
      } finally {
        await database?.close();
      }
    } catch {
      failed = true;
      observability.event('runtime.failed', 'shutdown_failed');
    }

    if (!reportSummary(summary)) {
      failed = true;
      observability.event('runtime.failed');
    }

    if (!failed) {
      observability.event('runtime.stopped');
    }

    try {
      const flushed = await observability.shutdown(1000);

      process.exitCode = flushed && !failed ? 0 : 1;
    } finally {
      clearTimeout(shutdown);
      clearTimeout(drain);
      clearTimeout(watchdog);
      process.off('SIGINT', onSignal);
      process.off('SIGTERM', onSignal);
    }
  }
}

export async function runVaultMaintenance() {
  try {
    await main();
  } catch {
    process.exitCode = 1;
  }
}

/* v8 ignore next -- The compiled child tests exercise both CommonJS entry detection paths. */
if (require.main === module) {
  void runVaultMaintenance();
}
