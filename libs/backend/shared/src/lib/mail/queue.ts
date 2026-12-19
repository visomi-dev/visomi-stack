import { randomUUID } from 'node:crypto';

import { Queue, UnrecoverableError, Worker, type Job } from 'bullmq';
import { Redis } from 'ioredis';

import { deliverMail, mailPayload, type MailPayload, type MailQueue } from './messages';
import type { MailTransport } from './smtp';

const queueName = 'auth-mail-v1';
const jobName = 'mail.deliver';
const attempts = 5;

type MailJobData = { payload?: MailPayload; carrier?: unknown };
type JobTelemetry = {
  runJob: (carrier: unknown, work: () => Promise<void>, operation: typeof jobName) => Promise<void>;
};

function redisConnection(url: string, producer: boolean) {
  if (!['redis:', 'rediss:'].includes(URL.parse(url)?.protocol ?? '')) {
    throw new Error('queue_configuration_invalid');
  }

  return new Redis(url, {
    lazyConnect: true,
    maxRetriesPerRequest: producer ? 0 : null,
    ...(producer ? { enableOfflineQueue: false, commandTimeout: 2_000 } : {}),
  });
}

export type MailQueueResource = MailQueue & { close: () => Promise<void> };

export function createMailQueue(
  url: string,
  captureJobContext: () => unknown,
  reportFailure: () => void,
): MailQueueResource {
  const connection = redisConnection(url, true);
  const queue = new Queue<MailJobData>(queueName, { connection });

  queue.on('error', () => reportFailure());

  return {
    async enqueue(payload) {
      const result = mailPayload.safeParse(payload);

      if (!result.success) {
        throw new Error('mail_job_invalid');
      }

      await queue.add(
        jobName,
        { payload: result.data, carrier: captureJobContext() },
        {
          jobId: randomUUID(),
          attempts,
          backoff: { type: 'exponential', delay: 1000 },
          removeOnComplete: true,
          removeOnFail: { age: 600, count: 100 },
          stackTraceLimit: 0,
        },
      );
    },
    async close() {
      try {
        await queue.close();
      } finally {
        connection.disconnect();
      }
    },
  };
}

export function processMailJob(transport: MailTransport, telemetry: JobTelemetry) {
  return (job: Pick<Job<MailJobData>, 'name' | 'data' | 'attemptsMade' | 'opts' | 'updateData'>) =>
    telemetry.runJob(
      job.data?.carrier,
      async () => {
        const payload = mailPayload.safeParse(job.data?.payload);

        if (job.name !== jobName || !payload.success) {
          await discardPayload(job);

          throw new UnrecoverableError('mail_job_invalid');
        }

        if (payload.data.kind === 'code' && payload.data.expiresAt <= Date.now()) {
          await discardPayload(job);

          throw new UnrecoverableError('mail_code_expired');
        }

        try {
          await deliverMail(transport, payload.data);
        } catch {
          if (job.attemptsMade + 1 >= (job.opts.attempts ?? 1)) {
            await discardPayload(job);
          }

          throw new Error('mail_delivery_failed');
        }
      },
      jobName,
    );
}

async function discardPayload(job: Pick<Job<MailJobData>, 'updateData'>) {
  try {
    await job.updateData({});
  } catch {
    throw new Error('mail_job_cleanup_failed');
  }
}

export function createMailWorker(
  url: string,
  transport: MailTransport,
  telemetry: JobTelemetry,
  concurrency: number,
  reportFailure: () => void,
) {
  const connection = redisConnection(url, false);
  const worker = new Worker<MailJobData>(queueName, processMailJob(transport, telemetry), {
    connection,
    concurrency,
    autorun: false,
  });

  worker.on('error', () => reportFailure());

  return {
    async ready() {
      await worker.waitUntilReady();
    },
    run: () => worker.run(),
    async close() {
      try {
        await worker.close();
      } finally {
        connection.disconnect();
      }
    },
  };
}
