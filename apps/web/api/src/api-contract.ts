import { existsSync, readFileSync, writeFileSync } from 'node:fs';

import { keyDomainSchema } from '@visomi-stack/shared-db';

import { exampleVaultDeleteContract } from './db/contracts';
import { exampleContracts, examplePath } from './example/router';
import { authContracts, createDocumentForContracts } from './openapi';

export function createNativeApiDocument() {
  const examples = exampleContracts().filter(
    ({ operationId }) =>
      operationId !== 'persistence_maintenance' && operationId !== 'cloud_example_persistence_maintenance',
  );

  return createDocumentForContracts(
    '/api',
    [
      ...authContracts,
      ...examples,
      { ...exampleVaultDeleteContract, path: `${examplePath}/vault${exampleVaultDeleteContract.path}` },
    ],
    { VaultKeyDomain: keyDomainSchema },
  );
}

function serializeDocumentValue(_key: string, value: unknown) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const fields = value as Record<string, unknown>;
    const sorted = Object.fromEntries(
      Object.keys(fields)
        .sort()
        .map((name) => [name, fields[name]]),
    );

    // An integer constant has the same accepted value with the narrower type.
    if (fields['type'] === 'number' && Number.isInteger(fields['const'])) {
      sorted['type'] = 'integer';
    }

    return sorted;
  }

  return value;
}

export function updateApiContract(path: string, check: boolean) {
  const expected = `${JSON.stringify(createNativeApiDocument(), serializeDocumentValue, 2)}\n`;

  if (!check) {
    writeFileSync(path, expected);
  } else if (!existsSync(path) || readFileSync(path, 'utf8') !== expected) {
    throw new Error('The committed OpenAPI document is out of date. Run pnpm nx run web-api:api-contract-generate.');
  }
}
