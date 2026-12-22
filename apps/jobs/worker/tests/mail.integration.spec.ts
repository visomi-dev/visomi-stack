import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { InMemorySpanExporter } from '@opentelemetry/sdk-trace';
import { createMailQueue, createMailWorker, createSmtp } from '@visomi-stack/backend-shared';
import { createTestCompose, testProjectPrefix } from '@visomi-stack/dev-testing';
import { runTestCompose } from '@visomi-stack/dev-testing/postgres';
import { initializeObservability } from '@visomi-stack/web-backend-shared';
import { expect, it } from 'vitest';

it('delivers queued mail through SMTP after a transient failure and keeps the request trace', async () => {
  const directory = await mkdtemp(join(tmpdir(), testProjectPrefix));
  const owner = await createTestCompose(directory, directory, 'web-api');
  const exporter = new InMemorySpanExporter();
  const telemetry = initializeObservability({
    service: 'worker',
    version: '0.0.1',
    environment: 'test',
    spanExporter: exporter,
    destination: { write: () => undefined },
  });
  let producer: ReturnType<typeof createMailQueue> | undefined;
  let worker: ReturnType<typeof createMailWorker> | undefined;
  let smtp: ReturnType<typeof createSmtp> | undefined;
  let running: Promise<void> | undefined;

  async function port(service: string, internal: string) {
    const { stdout } = await runTestCompose(owner, ['port', service, internal]);
    const published = Number(stdout.trim().split(':').at(-1));

    expect(published).toBeGreaterThan(0);

    return published;
  }

  try {
    await writeFile(join(directory, 'compose.env'), '');

    await copyFile(
      new URL('../../../../libs/backend/shared/tests/support/smtp.cjs', import.meta.url),
      join(directory, 'smtp.cjs'),
    );

    await runTestCompose(owner, ['up', '-d', '--wait', 'redis', 'smtp-fixture']);

    const redisPort = await port('redis', '6379');
    const smtpPort = await port('smtp-fixture', '2525');
    const redis = `redis://127.0.0.1:${redisPort}`;

    smtp = createSmtp({
      host: '127.0.0.1',
      port: smtpPort,
      secure: false,
      from: 'auth@example.test',
      allowInsecureLocal: true,
    });
    const report = () => telemetry.event('runtime.failed');

    worker = createMailWorker(redis, smtp, telemetry, 1, report);
    producer = createMailQueue(redis, telemetry.captureJobContext, report);

    await worker.ready();

    const request = telemetry.beginHttp();
    const context = request.run(telemetry.captureJobContext);
    const to = 'fixture@example.test';

    await request.run(async () => {
      // The producer intentionally fails fast until its first Redis connection is ready.
      await expect
        .poll(async () =>
          producer!
            .enqueue({
              kind: 'code',
              to,
              origin: 'https://example.test',
              purpose: 'email_verify',
              code: '012345',
              expiresAt: Date.now() + 60_000,
            })
            .then(
              () => true,
              () => false,
            ),
        )
        .toBe(true);
    });

    request.finish('success', 200, 'auth.email.request');
    running = worker.run();

    await expect
      .poll(() => exporter.getFinishedSpans().filter((span) => span.name === 'job.execute').length, {
        timeout: 10_000,
      })
      .toBe(2);

    const attempts = exporter.getFinishedSpans().filter((span) => span.name === 'job.execute');

    expect(attempts.map(({ attributes }) => attributes.outcome)).toEqual(['error', 'success']);
    for (const span of attempts) {
      expect(span.spanContext().traceId).toBe(context?.traceId);
      expect(span.parentSpanContext?.spanId).toBe(context?.spanId);
      expect(span.attributes.operation).toBe('mail.deliver');
      expect(JSON.stringify(span.attributes)).not.toContain(to);
      expect(JSON.stringify(span.attributes)).not.toContain('012345');
    }

    const mailbox = await readFile(join(directory, 'mailbox.jsonl'), 'utf8');
    const [delivery] = mailbox.trim().split('\n');

    expect(mailbox.trim().split('\n')).toHaveLength(1);
    expect(JSON.parse(delivery)).toMatchObject({ to, raw: expect.stringContaining('012345') });
  } finally {
    try {
      await Promise.all([worker?.close(), producer?.close()]);

      await running;
    } finally {
      smtp?.close();

      await telemetry.shutdown();

      await runTestCompose(owner, ['--profile', 'mail-integration', 'down', '--volumes', '--remove-orphans']);

      await rm(directory, { recursive: true, force: true });
    }
  }
});
