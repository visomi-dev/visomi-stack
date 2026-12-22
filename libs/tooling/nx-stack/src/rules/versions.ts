import { z } from 'zod';

import { readJson, type Snapshot } from '../snapshot';
import { type StackConfig } from '../spec/config';
import { spec } from '../spec/spec';

const manifest = z.object({
  packageManager: z.string().optional(),
  engines: z.object({ node: z.string().optional() }).optional(),
  devEngines: z
    .object({
      runtime: z
        .union([
          z.object({ name: z.string(), version: z.string().optional() }),
          z.array(z.object({ name: z.string(), version: z.string().optional() })),
        ])
        .optional(),
    })
    .optional(),
  dependencies: z.record(z.string(), z.string()).optional(),
  devDependencies: z.record(z.string(), z.string()).optional(),
  optionalDependencies: z.record(z.string(), z.string()).optional(),
});

export function readManifest(snapshot: Snapshot) {
  return manifest.parse(readJson(snapshot, 'package.json'));
}

type Manifest = z.infer<typeof manifest>;

export function packageManager({ packageManager: declared }: Manifest) {
  const expected = `pnpm@${spec.tools.pnpm}`;

  return declared?.split('+')[0] === expected
    ? []
    : [{ path: 'package.json', message: `Set packageManager to "${expected}".` }];
}

export function nodeVersion({ engines, devEngines }: Manifest) {
  const runtimes = [devEngines?.runtime].flat();
  const versions = runtimes.filter((entry) => entry?.name === 'node').map((entry) => entry?.version);

  if (engines?.node !== undefined) {
    versions.push(engines.node);
  }

  return versions.length > 0 && versions.every((version) => version === spec.tools.node)
    ? []
    : [
        {
          path: 'package.json',
          message: `Declare Node "${spec.tools.node}" in engines.node or devEngines.runtime and keep both in sync when present.`,
        },
      ];
}

function declarations(pkg: Manifest, filter: (name: string) => boolean): [string, string][] {
  return [pkg.dependencies, pkg.devDependencies, pkg.optionalDependencies].flatMap((section) =>
    Object.entries(section ?? {}).filter(([name]) => filter(name)),
  );
}

function mismatches(deps: [string, string][], expected: string): string[] {
  return deps.filter(([, version]) => /^[~^]?(\d+\.\d+)\.\d+$/u.exec(version)?.[1] !== expected).map(([name]) => name);
}

export function nxVersion(pkg: Manifest) {
  const deps = declarations(pkg, (name) => name === 'nx' || name.startsWith('@nx/'));
  const names = mismatches(deps, spec.tools.nx);

  if (deps.every(([name]) => !(name === 'nx'))) {
    names.push('nx');
  }

  return names.length === 0
    ? []
    : [
        {
          path: 'package.json',
          message: `Declare Nx ${spec.tools.nx}.x for ${[...new Set(names)].sort().join(', ')}.`,
        },
      ];
}

export function angularVersion(pkg: Manifest) {
  const deps = declarations(pkg, (name) => /^@angular(?:-devkit)?\//u.test(name));
  const names = [...new Set(mismatches(deps, spec.tools.angular))].sort();

  return names.length === 0
    ? []
    : [{ path: 'package.json', message: `Declare Angular ${spec.tools.angular}.x for ${names.join(', ')}.` }];
}

export function stackVersion(config: StackConfig) {
  const current = config.stack.split('.').map(BigInt);
  const expected = spec.version.split('.').map(BigInt);
  const firstDifference = current.findIndex((part, index) => part !== expected[index]);

  return firstDifference >= 0 && current[firstDifference] < expected[firstDifference]
    ? [{ path: 'stack.json', message: `Update stack.json from Stack ${config.stack} to ${spec.version}.` }]
    : [];
}
