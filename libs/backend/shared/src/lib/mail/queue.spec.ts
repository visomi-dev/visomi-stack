import { afterEach, describe, expect, it, vi } from 'vitest';

import { createMailQueue, createMailWorker, processMailJob } from './queue';

const mocks = vi.hoisted(() => ({
  add: vi.fn(),
  close: vi.fn(),
  disconnect: vi.fn(),
  redis: vi.fn(),
  on: vi.fn(),
  ready: vi.fn(),
  run: vi.fn(),
}));

vi.mock('ioredis', () => ({
  Redis: class {
    disconnect = mocks.disconnect;

    constructor(...args: unknown[]) {
      mocks.redis(...args);
    }
  },
}));
vi.mock('bullmq', async (load) => {
  const bullmq = await load<Record<string, unknown>>();

  return {
    ...bullmq,
    Queue: class {
      add = mocks.add;
      close = mocks.close;
      on = mocks.on;
    },
    Worker: class {
      close = mocks.close;
      on = mocks.on;
      run = mocks.run;
      waitUntilReady = mocks.ready;
    },
  };
});

const carrier = { version: 1, traceId: 'a'.repeat(32) };
const payload = {
  kind: 'code' as const,
  origin: 'https://app.example.test',
  to: 'user@example.test',
  purpose: 'email_verify' as const,
  code: '012345',
  expiresAt: Date.now() + 60_000,
};
const url = 'redis://127.0.0.1:6379';

afterEach(() => vi.resetAllMocks());

describe('mail queue resource', () => {
  it('separates the job context, randomizes IDs and bounds retries and retention', async () => {
    const failure = vi.fn();
    const queue = createMailQueue(url, () => carrier, failure);

    await expect(queue.enqueue({ ...payload, code: 'bad' })).rejects.toThrow('mail_job_invalid');

    for (const invalid of [
      { ...payload, origin: 'not-an-origin' },
      { ...payload, to: 'a\u0000@example.test' },
      { ...payload, to: 'a\u007f@example.test' },
    ]) {
      await expect(queue.enqueue(invalid)).rejects.toThrow('mail_job_invalid');
    }
    expect(mocks.add).not.toHaveBeenCalled();

    await queue.enqueue(payload);

    await queue.enqueue(payload);

    expect(mocks.add).toHaveBeenCalledWith(
      'mail.deliver',
      { payload, carrier },
      {
        jobId: expect.stringMatching(/^[a-f0-9-]{36}$/),
        attempts: 5,
        backoff: { type: 'exponential', delay: 1000 },
        removeOnComplete: true,
        removeOnFail: { age: 600, count: 100 },
        stackTraceLimit: 0,
      },
    );
    expect(mocks.add.mock.calls[0][2].jobId).not.toBe(mocks.add.mock.calls[1][2].jobId);
    mocks.on.mock.calls[0][1](new Error('synthetic private error'));
    expect(failure).toHaveBeenCalledExactlyOnceWith();

    await queue.close();

    expect(mocks.disconnect).toHaveBeenCalledOnce();
  });

  it('rejects invalid Redis config and releases the worker connection on close failure', async () => {
    const transport = { send: vi.fn(), close: vi.fn() };
    const telemetry = { runJob: vi.fn() };
    const failure = vi.fn();

    for (const invalid of ['invalid', 'https://example.test']) {
      expect(() => createMailWorker(invalid, transport, telemetry, 2, failure)).toThrow('queue_configuration_invalid');
    }
    const worker = createMailWorker(url, transport, telemetry, 2, failure);

    await worker.ready();

    await worker.run();

    expect(mocks.ready).toHaveBeenCalledOnce();
    expect(mocks.run).toHaveBeenCalledOnce();
    mocks.on.mock.calls[0][1](new Error('synthetic private error'));
    expect(failure).toHaveBeenCalledExactlyOnceWith();
    mocks.close.mockRejectedValueOnce(new Error('synthetic failure'));

    await expect(worker.close()).rejects.toThrow('synthetic failure');

    expect(mocks.disconnect).toHaveBeenCalledOnce();
  });
});

describe('authentication mail handler', () => {
  function setup() {
    const send = vi.fn();
    const updateData = vi.fn();
    const runJob = vi.fn((_carrier: unknown, work: () => Promise<void>) => work());
    const job = {
      name: 'mail.deliver',
      data: { payload, carrier },
      attemptsMade: 0,
      opts: { attempts: 5 },
      updateData,
    };

    return { send, updateData, runJob, job, process: processMailJob({ send, close: vi.fn() }, { runJob }) };
  }

  it('renders only the domain payload using the existing template', async () => {
    const fixture = setup();

    await fixture.process(fixture.job);

    expect(fixture.runJob).toHaveBeenCalledWith(carrier, expect.any(Function), 'mail.deliver');
    expect(fixture.send).toHaveBeenCalledExactlyOnceWith({
      to: payload.to,
      subject: 'Verify your email',
      text: expect.stringContaining(payload.code),
      html: expect.stringContaining(payload.code),
    });
    expect(fixture.updateData).not.toHaveBeenCalled();
  });

  it.each([
    ['unknown job', 'unknown', payload, 'mail_job_invalid'],
    ['invalid data', 'mail.deliver', { ...payload, origin: 'https://app.example.test/private' }, 'mail_job_invalid'],
    ['expired code', 'mail.deliver', { ...payload, expiresAt: 1 }, 'mail_code_expired'],
  ])('discards the payload for %s', async (_description, name, invalid, message) => {
    const fixture = setup();

    await expect(fixture.process({ ...fixture.job, name, data: { payload: invalid } })).rejects.toMatchObject({
      name: 'UnrecoverableError',
      message,
    });

    expect(fixture.updateData).toHaveBeenCalledExactlyOnceWith({});
    expect(fixture.send).not.toHaveBeenCalled();
  });

  it('rejects a missing job envelope as malformed', async () => {
    const fixture = setup();

    await expect(fixture.process({ ...fixture.job, data: undefined! })).rejects.toThrow('mail_job_invalid');
  });

  it('retains data during retry, clears it on the final failure and sanitizes errors', async () => {
    const fixture = setup();

    fixture.send.mockRejectedValue(new Error('synthetic SMTP detail'));

    await expect(fixture.process(fixture.job)).rejects.toThrow('mail_delivery_failed');

    expect(fixture.updateData).not.toHaveBeenCalled();

    const finalAttempt = { ...fixture.job, attemptsMade: 4 };

    await expect(fixture.process(finalAttempt)).rejects.toThrow('mail_delivery_failed');

    expect(fixture.updateData).toHaveBeenCalledExactlyOnceWith({});

    fixture.updateData.mockRejectedValueOnce(new Error('synthetic Redis detail'));

    await expect(fixture.process({ ...fixture.job, opts: {} })).rejects.toThrow('mail_job_cleanup_failed');
  });
});
