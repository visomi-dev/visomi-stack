import { createMailWorker, createSmtp, type MailTransport } from '@visomi-stack/backend-shared';
import { initializeObservability } from '@visomi-stack/web-backend-shared';

import packageJson from '../package.json' with { type: 'json' };

import { workerConfig } from './config';

const telemetry = initializeObservability({
  service: 'worker',
  version: packageJson.version,
  environment: process.env.NODE_ENV,
});
let worker: ReturnType<typeof createMailWorker> | undefined;
let smtp: MailTransport | undefined;
let stopping = false;

async function within<T>(operation: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    const result = await Promise.race([
      operation,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('worker_deadline')), ms);
      }),
    ]);

    return result;
  } finally {
    clearTimeout(timer);
  }
}

async function stop(exitCode: number) {
  if (stopping) {
    return;
  }

  stopping = true;

  let failed = false;

  try {
    if (worker) {
      await within(worker.close(), 15_000);
    }
  } catch {
    failed = true;
  }

  smtp?.close();

  if (failed) {
    telemetry.event('runtime.failed', 'shutdown_timeout');
  } else if (exitCode) {
    telemetry.event('runtime.failed', 'startup_failed');
  } else {
    telemetry.event('runtime.stopped');
  }

  const flushed = await telemetry.shutdown(1000);

  // An unfinished BullMQ close may still own sockets after the deadline.
  process.exit(flushed && !failed ? exitCode : 1);
}

async function start() {
  const { url, smtp: config, concurrency } = workerConfig(process.env);

  smtp = createSmtp(config);
  worker = createMailWorker(url, smtp, telemetry, concurrency, () => telemetry.event('runtime.failed'));

  await within(worker.ready(), 5000);

  if (stopping) {
    return;
  }

  telemetry.event('runtime.started');

  await worker.run();
}

process.once('SIGINT', () => void stop(0));
process.once('SIGTERM', () => void stop(0));
void start().catch(() => stop(1));
