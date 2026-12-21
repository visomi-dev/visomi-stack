import { VaultExampleNavigation } from './example/vault/vault-example-navigation';
import { ExamplePrivateResource } from './example-private-resource';
import { ExampleVaultProfile } from './example-vault-profile';
import { ExampleVaultWorkspaces } from './example-vault-workspaces';
import { ExampleWorkspace } from './example-workspace';

import { DatabaseHttp } from '@visomi-stack/web-angular/app/shared/db/http';
import { AuthHttp } from '@visomi-stack/web-angular/app/auth/shared/http';

export const exampleWorkspaceProviders = [
  ExampleWorkspace,
  DatabaseHttp,
  AuthHttp,
  ExamplePrivateResource,
  ExampleVaultProfile,
  ExampleVaultWorkspaces,
  VaultExampleNavigation,
];
