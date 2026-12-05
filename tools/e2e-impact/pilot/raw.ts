import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { resolvePorts } from '../../../libs/development/testing/src/lib/ports.cjs';

import { digest, repoFile, root, safeArtifact, type Range, type Script } from './model';

type Entry = { url: string; source?: string; functions: { ranges: Range[] }[] };

const { ports } = resolvePorts();
const browserPorts = new Set([ports.e2eApp, ports.e2eAppGateway, ports.e2eAuth, ports.e2eSite].map(String));

function scriptArtifact(url: string, browser: boolean): string | undefined {
  try {
    const parsed = new URL(url);

    if (!browser) {
      return parsed.protocol === 'file:' ? repoFile(fileURLToPath(parsed)) : undefined;
    }

    if (parsed.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(parsed.hostname)) {
      return;
    }

    if (!browserPorts.has(parsed.port)) {
      return;
    }

    const { pathname } = parsed;

    if (/^\/app\/(?:en|es)\/[\w.-]+\.js$/.test(pathname)) {
      return `dist/apps/web/app/browser/${pathname.slice(5)}`;
    }

    if (/^\/_astro\/[\w.-]+\.js$/.test(pathname)) {
      return `dist/apps/web/site/client${pathname}`;
    }
  } catch {
    // Anonymous and non-build scripts have no local artifact.
  }

  return undefined;
}

const fingerprints = new Map<string, { scriptHash: string; mapHash: string | null }>();

export function sanitize(entries: Entry[], browser: boolean): Script[] {
  return entries.flatMap(({ url, source, functions }) => {
    const artifact = scriptArtifact(url, browser);

    if (!artifact || !safeArtifact(artifact)) {
      return [];
    }

    let fingerprint = fingerprints.get(artifact);

    if (!fingerprint) {
      const file = join(root, artifact);
      let mapHash: string | null = null;

      try {
        mapHash = digest(readFileSync(`${file}.map`));
      } catch {
        // The builder marks this artifact incomplete.
      }
      fingerprint = { scriptHash: digest(readFileSync(file)), mapHash };
      fingerprints.set(artifact, fingerprint);
    }

    const browserHash = source === undefined ? '' : digest(source);
    const scriptHash = browser ? browserHash : fingerprint.scriptHash;

    if (scriptHash !== fingerprint.scriptHash) {
      return [{ artifact, scriptHash: '', mapHash: fingerprint.mapHash, functions: [] }];
    }

    if (functions.every(({ ranges }) => !(ranges[0]?.count > 0))) {
      return [];
    }

    return [
      {
        artifact,
        scriptHash,
        mapHash: fingerprint.mapHash,
        // Zero-count function boundaries keep an executed outer range from swallowing uncalled functions.
        functions: functions.map(({ ranges }) =>
          ranges.map(({ startOffset, endOffset, count }) => ({ startOffset, endOffset, count })),
        ),
      },
    ];
  });
}
