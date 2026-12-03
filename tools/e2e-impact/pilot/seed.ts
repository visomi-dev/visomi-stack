import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { inspect } from './ast';
import { git, root } from './model';

export const seeds = {
  auth: {
    file: 'apps/web/app/src/app/auth/email/account/account.ts',
    name: 'Account.change',
    spec: 'apps/web/app-e2e/auth/security.auth.spec.ts',
  },
  vault: {
    file: 'apps/web/app/src/app/db/example-workspace.ts',
    name: 'ExampleWorkspace.unlockWithPin',
    spec: 'apps/web/app-e2e/auth/pin.auth.spec.ts',
  },
  pairing: {
    file: 'apps/web/app/src/app/db/example-pairing-code.ts',
    name: 'generatePairingCode',
    spec: 'apps/web/app-e2e/auth/vault-pairing.auth.spec.ts',
  },
  cloud: {
    file: 'apps/web/app/src/app/db/example/cloud/cloud-example.ts',
    name: 'CloudExample.saveNote',
    spec: 'apps/web/app-e2e/auth/cloud-example.auth.spec.ts',
  },
  site: {
    file: 'apps/web/site/src/observability.ts',
    name: 'preserveFragment',
    spec: 'apps/web/site/e2e/website.spec.ts',
  },
  api: {
    file: 'apps/web/api/src/auth/password/crypto.ts',
    name: 'verifyPassword',
    spec: 'apps/web/app-e2e/auth/access.auth.spec.ts',
  },
} as const;

export function seed(id: string, command: 'apply' | 'revert' | 'compare') {
  if (!Object.hasOwn(seeds, id)) {
    throw new Error('unknown_seed');
  }

  const entry = seeds[id as keyof typeof seeds];
  const { file, name } = entry;
  const path = join(root, file);

  if (realpathSync(path) !== path) {
    throw new Error('seed_requires_regular_source');
  }

  const original = git('show', `HEAD:${file}`);
  const candidates = inspect(file, original).named.filter((fn) => fn.name === name);
  const start = candidates[0]?.body[0];

  if (candidates.length !== 1 || original[start] !== '{') {
    throw new Error('seed_function_changed');
  }

  const line = original.lastIndexOf('\n', start) + 1;
  const indent = /^ */.exec(original.slice(line))![0];
  const marker = 'vis152_seeded_regression';
  const snippet = `\n${indent}  if (String('${marker}') === '${marker}') {\n${indent}    throw new Error('${marker}');\n${indent}  }\n`;
  const mutated = original.slice(0, start + 1) + snippet + original.slice(start + 1);
  const current = readFileSync(path, 'utf8');

  if (current !== (command === 'apply' ? original : mutated)) {
    throw new Error('seed_requires_exact_preimage');
  }

  if (command !== 'compare') {
    writeFileSync(path, command === 'apply' ? mutated : original);
  }

  return { ...entry, text: mutated };
}
