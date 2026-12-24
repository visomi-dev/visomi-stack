import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { ScheduledVaultMaintenanceSkipped } from './access/service';

const runtime = vi.hoisted(() => {
  const limit = vi.fn();
  const select = vi.fn(() => ({
    from: () => ({ innerJoin: () => ({ where: () => ({ orderBy: () => ({ limit }) }) }) }),
  }));
  const database = { db: { select }, pool: { query: vi.fn() }, close: vi.fn() };
  const objects = { close: vi.fn() };
  const telemetry = { event: vi.fn(), shutdown: vi.fn() };

  return {
    limit,
    database,
    objects,
    telemetry,
    createDatabase: vi.fn<(url: string, onError: () => void) => typeof database>(),
    createObjects: vi.fn<() => typeof objects | undefined>(),
    initialize: vi.fn<() => typeof telemetry>(),
    batch: vi.fn(),
  };
});

vi.mock('@visomi-stack/backend-db', async (original) => {
  const actual = await original<object>();

  return { ...actual, createDatabase: runtime.createDatabase };
});
vi.mock('@visomi-stack/web-backend-shared', async (original) => {
  const actual = await original<object>();

  return { ...actual, initializeObservability: runtime.initialize };
});
vi.mock('./db/s3-backup', () => ({ createBackupObjects: runtime.createObjects }));
vi.mock('./db/maintenance', () => ({
  PersistenceMaintenance: class {
    runScheduledVaultBatch = runtime.batch;
  },
}));

const exitCode = process.exitCode;
const signals = new Map<string, () => void>();
const target = { tenantId: 'synthetic-tenant', scopeId: 'synthetic-scope' };
const scope = (i: number) => ({ ...target, scopeId: String(i) });

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  vi.stubEnv('VAULT_MAINTENANCE_ENABLED', 'true');
  vi.stubEnv('DATABASE_URL', 'postgresql://synthetic/unused');
  vi.spyOn(console, 'log').mockReturnValue(undefined);
  signals.clear();
  vi.spyOn(process, 'on').mockImplementation((signal, listener) => {
    signals.set(String(signal), listener as () => void);

    return process;
  });
  vi.spyOn(process, 'off').mockReturnValue(process);
  runtime.createDatabase.mockReturnValue(runtime.database);
  runtime.createObjects.mockReturnValue(runtime.objects);
  runtime.initialize.mockReturnValue(runtime.telemetry);
  runtime.telemetry.shutdown.mockResolvedValue(true);
  runtime.limit.mockResolvedValue([]);
  runtime.batch.mockResolvedValue({});
});

afterEach(() => {
  process.exitCode = exitCode;
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it.each([undefined, 'false', 'invalid'])('handles opt-in value %s before creating clients', async (value) => {
  vi.stubEnv('VAULT_MAINTENANCE_ENABLED', value);

  const { runVaultMaintenance } = await import('./maintenance');

  await runVaultMaintenance();

  expect(process.exitCode).toBe(value === 'invalid' ? 1 : exitCode);
  expect(runtime.createDatabase).not.toHaveBeenCalled();
  expect(runtime.createObjects).not.toHaveBeenCalled();
});

it.each(['database configuration', 'storage configuration', 'database probe'])(
  'reports failures in %s and closes any clients it created',
  async (failure) => {
    if (failure === 'database configuration') {
      vi.stubEnv('DATABASE_URL', undefined);
    } else if (failure === 'storage configuration') {
      runtime.createObjects.mockReturnValue(undefined);
    } else if (failure === 'database probe') {
      runtime.database.pool.query.mockRejectedValue(new Error('Synthetic private error'));
    }

    const { runVaultMaintenance } = await import('./maintenance');

    await runVaultMaintenance();

    expect(runtime.batch).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
    expect(runtime.telemetry.event).toHaveBeenCalledWith('runtime.failed', 'startup_failed');

    if (!(failure === 'database probe')) {
      return;
    }

    expect(runtime.database.close).toHaveBeenCalledOnce();
    expect(runtime.objects.close).toHaveBeenCalledOnce();
  },
);

it('pages, bounds progress per scope and continues after skips and failures', async () => {
  runtime.limit
    .mockResolvedValueOnce(Array.from({ length: 32 }, (_, i) => scope(i)))
    .mockResolvedValueOnce([scope(32)]);
  runtime.batch
    .mockRejectedValueOnce(new ScheduledVaultMaintenanceSkipped())
    .mockRejectedValueOnce(new Error('Synthetic workspace failure'))
    .mockResolvedValueOnce({ receipts: 100 })
    .mockResolvedValueOnce({ receipts: 100 })
    .mockResolvedValueOnce({ receipts: 100 })
    .mockResolvedValueOnce({ receipts: 100 })
    .mockResolvedValueOnce({ receipts: 100 })
    .mockResolvedValueOnce({ receipts: 100 })
    .mockResolvedValueOnce({ receipts: 100 })
    .mockResolvedValueOnce({});

  const { runVaultMaintenance } = await import('./maintenance');

  await runVaultMaintenance();

  expect(runtime.limit.mock.calls).toEqual([[32], [32]]);
  expect(runtime.batch.mock.calls.filter(([selected]) => selected.scopeId === '2')).toHaveLength(4);
  expect(runtime.batch.mock.calls.filter(([selected]) => selected.scopeId === '3')).toHaveLength(4);
  expect(runtime.batch).toHaveBeenLastCalledWith(scope(32), 'private-resources', { limit: 100 });
  expect(JSON.parse(vi.mocked(console.log).mock.calls[0][0])).toMatchObject({
    completed: true,
    workspacesProcessed: 31,
    workspacesSkipped: 1,
    workspacesFailed: 1,
    workspacesWithRemainingWork: 1,
    receipts: 700,
  });
  expect(process.exitCode).toBe(1);
});

it.each(['deadline', 'SIGINT'])('finishes the current batch at the %s', async (stop) => {
  runtime.limit.mockResolvedValue(stop === 'deadline' ? [scope(0)] : [scope(0), scope(1)]);
  runtime.batch.mockImplementationOnce(() => {
    if (stop === 'deadline') {
      vi.advanceTimersByTime(10 * 60_000);
    } else {
      signals.get(stop)!();
      signals.get(stop)!();
    }

    return { events: 1 };
  });

  const { runVaultMaintenance } = await import('./maintenance');

  await runVaultMaintenance();

  expect(runtime.batch).toHaveBeenCalledOnce();
  expect(console.log).toHaveBeenCalledWith(expect.stringContaining('"completed":false'));
  expect(console.log).toHaveBeenCalledWith(expect.stringContaining('"events":1'));
  expect(runtime.database.close).toHaveBeenCalledOnce();
  expect(runtime.objects.close).toHaveBeenCalledOnce();
  expect(runtime.telemetry.event).toHaveBeenCalledWith('runtime.stopped');
  expect(vi.getTimerCount()).toBe(0);
  expect(process.exitCode).toBe(0);
});

it.each(['pool error', 'page query', 'object close', 'telemetry flush', 'invalid totals'])(
  'exits non-zero after %s fails',
  async (failure) => {
    if (failure === 'pool error') {
      runtime.createDatabase.mockImplementation((_url, onError) => {
        onError();

        return runtime.database;
      });
    } else if (failure === 'page query') {
      runtime.limit.mockRejectedValue(new Error('Synthetic query failure'));
    } else if (failure === 'object close') {
      runtime.objects.close.mockImplementation(() => {
        throw new Error('Synthetic object close failure');
      });
    } else if (failure === 'telemetry flush') {
      runtime.telemetry.shutdown.mockResolvedValue(false);
    } else if (failure === 'invalid totals') {
      runtime.limit.mockResolvedValue([target]);
      runtime.batch.mockResolvedValue({ receipts: -1 });
    }

    const { runVaultMaintenance } = await import('./maintenance');

    await runVaultMaintenance();

    expect(process.exitCode).toBe(1);
    expect(runtime.database.close).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);

    if (failure === 'page query') {
      expect(console.log).toHaveBeenCalledWith(expect.stringContaining('"completed":false'));
    }
  },
);

it('bounds shutdown if an owned resource hangs', async () => {
  const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
  let finishClosing!: () => void;
  const closing = new Promise<void>((resolve) => {
    finishClosing = resolve;
  });

  runtime.database.close.mockReturnValue(closing);

  const { runVaultMaintenance } = await import('./maintenance');
  const stopping = runVaultMaintenance();

  await vi.advanceTimersByTimeAsync(5_000);

  expect(runtime.telemetry.event).toHaveBeenCalledWith('runtime.failed', 'shutdown_timeout');
  expect(exit).toHaveBeenCalledExactlyOnceWith(1);

  finishClosing();

  await stopping;
});

it('leaves imports idle and reports an unexpected startup failure', async () => {
  const { runVaultMaintenance } = await import('./maintenance');

  expect(runtime.initialize).not.toHaveBeenCalled();

  runtime.initialize.mockImplementation(() => {
    throw new Error('Synthetic unexpected startup failure');
  });

  await runVaultMaintenance();

  expect(process.exitCode).toBe(1);
  expect(runtime.createDatabase).not.toHaveBeenCalled();
});
