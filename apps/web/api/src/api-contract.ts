import { existsSync, readFileSync, writeFileSync } from 'node:fs';

import { format, resolveConfig } from 'prettier';

import { exampleVaultDeleteContract } from './db/contracts';
import { exampleContracts, examplePath } from './example/router';
import { authContracts, createDocumentForContracts } from './openapi';

export function createNativeApiDocument() {
  const examples = exampleContracts().filter(
    ({ operationId }) =>
      operationId !== 'persistence_maintenance' && operationId !== 'cloud_example_persistence_maintenance',
  );

  return createDocumentForContracts('/api', [
    ...authContracts,
    ...examples,
    { ...exampleVaultDeleteContract, path: `${examplePath}/vault${exampleVaultDeleteContract.path}` },
  ]);
}

function sortKeys(_key: string, value: unknown) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const fields = value as Record<string, unknown>;

    return Object.fromEntries(
      Object.keys(fields)
        .sort()
        .map((name) => [name, fields[name]]),
    );
  }

  return value;
}

export async function updateApiContract(path: string, check: boolean) {
  const document = JSON.stringify(createNativeApiDocument(), sortKeys);
  const config = await resolveConfig(path);
  const expected = await format(document, { ...config, parser: 'json' });

  if (!check) {
    writeFileSync(path, expected);
  } else if (!existsSync(path) || readFileSync(path, 'utf8') !== expected) {
    throw new Error('The committed OpenAPI document is out of date. Run pnpm nx run web-api:api-contract-generate.');
  }
}
