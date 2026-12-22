import { smtpConfig } from '@visomi-stack/backend-shared';

export function workerConfig(environment: NodeJS.ProcessEnv) {
  const url = environment['QUEUE_REDIS_URL'];
  const smtp = smtpConfig(environment);
  const concurrency = Number(environment['MAIL_WORKER_CONCURRENCY'] ?? 2);

  if (!url || !smtp || !Number.isInteger(concurrency) || concurrency < 1 || concurrency > 10) {
    throw new Error('worker_configuration_invalid');
  }

  return { url, smtp, concurrency };
}
