import type { BackupObjects } from '@visomi-stack/backend-db';
import { syntheticHybridPolicy } from '@visomi-stack/shared-db';
import { Router } from 'express';

import type { AuthRuntime } from '../auth/runtime';
import { cloudExamplePolicy } from '../db/cloud-example';
import {
  exampleVaultSetupContract,
  exampleVaultWorkspacesContract,
  persistenceContracts,
  persistenceRecordContracts,
} from '../db/contracts';
import { createPersistenceRouter } from '../db/router';
import { vaultContracts } from '../db/vault-contracts';

import { cloudSharingContracts } from './cloud-sharing-contracts';

export const examplePath = '/example';

export function exampleContracts(harness = false) {
  const shared = Object.values(persistenceContracts);
  const records = Object.values(persistenceRecordContracts);
  const vault = [
    ...shared.map((contract) =>
      contract === persistenceContracts.listWorkspaces ? exampleVaultWorkspacesContract : contract,
    ),
    exampleVaultSetupContract,
    ...Object.values(vaultContracts),
    ...(harness ? records : []),
  ];
  const cloud = [
    ...[...shared, ...records].map((contract) => ({
      ...contract,
      operationId: `cloud_example_${contract.operationId}`,
    })),
    ...Object.values(cloudSharingContracts),
  ];

  return [
    ...vault.map((contract) => ({ ...contract, path: `${examplePath}/vault${contract.path}` })),
    ...cloud.map((contract) => ({ ...contract, path: `${examplePath}/cloud${contract.path}` })),
  ];
}

export function createExampleRouter(auth: AuthRuntime, harness?: boolean, objects?: BackupObjects) {
  const router = Router();

  router.use('/vault', createPersistenceRouter(auth, syntheticHybridPolicy, { harness, objects }));
  router.use('/cloud', createPersistenceRouter(auth, cloudExamplePolicy));

  return { router, contracts: exampleContracts(harness) };
}
