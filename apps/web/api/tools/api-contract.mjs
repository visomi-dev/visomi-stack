import { fileURLToPath } from 'node:url';

import { updateApiContract } from '../src/api-contract';

const path = fileURLToPath(new URL('../../../../libs/shared/api-contract/openapi.json', import.meta.url));

try {
  await updateApiContract(path, process.argv.includes('--check'));
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
