import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { startHttpChild } from './http-child';
import { checkoutRoot } from './ports.cjs';

const options = { cwd: checkoutRoot, env: { NODE_ENV: 'test' } };

describe('HTTP test child', () => {
  it('serves HTTP on the assigned port and captures output through shutdown', async () => {
    const api = await startHttpChild(
      [
        '-e',
        `require('node:http').createServer((_request, response) => response.end('synthetic'))
          .listen(Number(process.env.PORT), process.env.HOST, () => console.log('listening'));`,
      ],
      options,
    );

    try {
      const response = await fetch(api.origin);

      await expect(response.text()).resolves.toBe('synthetic');
    } finally {
      await api.cleanup();
    }

    await expect(api.closed).resolves.toEqual([null, 'SIGKILL']);

    expect(api.stdout).toBe('listening\n');
    expect(api.stderr).toBe('');
  });

  it('configures the gateway site origin with the port used by real HTTP requests', async () => {
    const gateway = await startHttpChild(
      [
        '-e',
        `const origin = new URL(process.env.SITE_ORIGIN);
        require('node:http').createServer((request, response) => {
          response.statusCode = request.headers.host === origin.host ? 200 : 404;
          response.end(origin.origin);
        }).listen(Number(process.env.PORT), process.env.HOST);`,
      ],
      { ...options, singleOrigin: true },
    );

    try {
      const response = await fetch(gateway.origin);

      expect(response.status).toBe(200);

      await expect(response.text()).resolves.toBe(gateway.origin);
    } finally {
      await gateway.cleanup();
    }
  });

  it.each([
    ['process.exit(7)', 'code=7, signal=null'],
    ["process.kill(process.pid, 'SIGTERM')", 'code=null, signal=SIGTERM'],
  ])('reports an early %s with the final stderr output', async (stop, status) => {
    const script = `process.stderr.write('synthetic startup diagnostic\\n', () => ${stop});`;

    await expect(startHttpChild(['-e', script], options)).rejects.toThrow(
      `HTTP child startup failed (${status})\nstderr:\nsynthetic startup diagnostic\n`,
    );
  });

  it('preserves the error when the child cannot spawn', async () => {
    const cwd = join(checkoutRoot, 'tmp/missing-http-child-cwd');

    await expect(startHttpChild(['-e', ''], { ...options, cwd })).rejects.toHaveProperty('cause.code', 'ENOENT');
  });
});
