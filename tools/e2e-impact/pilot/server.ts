import { Session } from 'node:inspector';
import type { Profiler } from 'node:inspector';
import { createServer } from 'node:net';
import { join, relative } from 'node:path';

import { captureDirectory, environment, schema, type Raw } from './model';
import { sanitize } from './raw';

export async function startServerCapture(role: string | undefined): Promise<void> {
  const directory = process.env[environment];

  if (!directory || !role || !/^(harness|auth-gateway|standalone|foundation-gateway|site-gateway)$/.test(role)) {
    return;
  }

  const path = relative(process.cwd(), join(captureDirectory(directory), `${role}.sock`));
  const inspector = new Session();

  inspector.connect();
  inspector.post('Profiler.enable');

  // The inspector stays in-process. The private Unix socket accepts only a snapshot trigger.
  await new Promise<void>((resolve, reject) =>
    inspector.post('Profiler.startPreciseCoverage', { callCount: true, detailed: true }, (error) =>
      error ? reject(new Error('coverage_profiler_start_failed')) : resolve(),
    ),
  );

  let busy = false;
  const server = createServer((socket) => {
    socket.setTimeout(10_000, () => socket.destroy());
    // Connecting to this private socket triggers one snapshot.
    socket.on('error', () => socket.destroy());

    if (busy) {
      socket.destroy();

      return;
    }

    busy = true;
    inspector.post('Profiler.takePreciseCoverage', (error, reply: Profiler.TakePreciseCoverageReturnType) => {
      busy = false;
      let raw: Raw = { schema, spec: null, source: 'server', scripts: [], issues: [] };

      try {
        if (error) {
          throw error;
        }

        raw.scripts = sanitize(reply.result, false);
      } catch {
        raw = { ...raw, issues: ['server-coverage'] };
      }
      socket.end(JSON.stringify(raw));
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', () => reject(new Error('coverage_socket_start_failed')));
    server.listen(path, resolve);
  });

  server.unref();
}
