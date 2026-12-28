import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type AddressInfo } from 'node:net';
import { join } from 'node:path';

import { checkoutRoot } from './ports.cjs';

const preload = join(checkoutRoot, 'libs/development/testing/src/lib/http-child-preload.cjs');

export async function startHttpChild(
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; singleOrigin?: true },
) {
  const host = '127.0.0.1';
  const env: NodeJS.ProcessEnv = { ...options.env, HOST: host, PORT: '0' };

  if (options.singleOrigin) {
    // A gateway checks the full Host header, including the port, against SITE_ORIGIN.
    const port = await availablePort(host);

    env['PORT'] = String(port);
    env['SITE_ORIGIN'] = `http://${host}:${port}`;
  }

  const child = spawn(process.execPath, ['--require', preload, ...args], {
    cwd: options.cwd,
    env,
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  const closed = once(child, 'close') as Promise<[code: number | null, signal: NodeJS.Signals | null]>;
  let stdout = '';
  let stderr = '';

  // The spawn overload with an IPC descriptor does not infer the two piped streams.
  child.stdout!.setEncoding('utf8').on('data', (chunk: string) => {
    stdout += chunk;
  });
  child.stderr!.setEncoding('utf8').on('data', (chunk: string) => {
    stderr += chunk;
  });

  const cleanup = async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
    }

    await closed;
  };

  try {
    const boundPort = await Promise.race([
      once(child, 'message', { signal: AbortSignal.timeout(5000) }).then(([port]) => port as number),
      closed.then(() => undefined),
    ]);

    if (boundPort === undefined) {
      throw new Error('HTTP child closed before readiness');
    }

    return {
      child,
      closed,
      cleanup,
      origin: `http://${host}:${boundPort}`,
      get stdout() {
        return stdout;
      },
      get stderr() {
        return stderr;
      },
    };
  } catch (cause) {
    await cleanup().catch(() => undefined);

    throw new Error(
      `HTTP child startup failed (code=${child.exitCode}, signal=${child.signalCode})\nstderr:\n${stderr}`,
      {
        cause,
      },
    );
  }
}

async function availablePort(host: string): Promise<number> {
  const probe = createServer().listen(0, host);

  await once(probe, 'listening');

  const { port } = probe.address() as AddressInfo;
  const closed = once(probe, 'close');

  probe.close();

  await closed;

  return port;
}
