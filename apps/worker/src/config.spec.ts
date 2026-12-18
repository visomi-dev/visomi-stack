import { describe, expect, it } from 'vitest';

import { workerConfig } from './config';

const env = { QUEUE_REDIS_URL: 'redis://127.0.0.1:6379', SMTP_HOST: 'smtp.example.test' };

describe('worker configuration', () => {
  it('defaults to two concurrent deliveries and accepts a bounded override', () => {
    expect(workerConfig(env).concurrency).toBe(2);
    expect(workerConfig({ ...env, MAIL_WORKER_CONCURRENCY: '4' }).concurrency).toBe(4);
  });

  it.each([
    { QUEUE_REDIS_URL: '' },
    { SMTP_HOST: '' },
    { MAIL_WORKER_CONCURRENCY: '0' },
    { MAIL_WORKER_CONCURRENCY: '2.5' },
    { MAIL_WORKER_CONCURRENCY: '11' },
  ])('requires queue and SMTP configuration and bounds concurrency', (override) => {
    expect(() => workerConfig({ ...env, ...override })).toThrow('worker_configuration_invalid');
  });
});
