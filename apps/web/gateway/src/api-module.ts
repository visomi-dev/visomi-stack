import type { BackupObjects, Database } from '@visomi-stack/backend-db';
import type { MailQueue, MailTransport, RealtimePublisher, VaultWatchTarget } from '@visomi-stack/backend-shared';
import type { Observability } from '@visomi-stack/web-backend-shared';
import type { Request, RequestHandler, Response } from 'express';
import type { Pool } from 'pg';

import type { AuthSnapshot } from './application-module';

// The gateway depends on the compiled public surface, not API source or auth internals.
export type EmbeddedAuthentication = {
  middleware: RequestHandler[];
  snapshot?: (request: Request) => AuthSnapshot;
  googleEnabled?: boolean;
  nativeAssociations?: { android?: unknown; apple?: unknown };
  surfaces?: Record<'auth' | 'app' | 'vault', RequestHandler[]>;
  handoff?: {
    issue: (request: Request, challenge: string, origin: string, target: string) => Promise<string>;
    exchange: (request: Request, response: Response, code: string, verifier: string, origin: string) => Promise<string>;
  };
  realtime?: {
    origin: string;
    readSession: RequestHandler;
    readUser: (serialized: unknown) => Promise<string | null>;
    watchExpiration: (sessionId: string, requestId: string) => Promise<number>;
    watchVault?: (session: { id: string; user: unknown; csrf?: string }, proof: unknown) => Promise<VaultWatchTarget>;
  };
};
export type ApiModule = {
  exampleApiVersion?: 1;
  createBackupObjects?: (environment: NodeJS.ProcessEnv) => BackupObjects | undefined;
  createApp: (options: {
    observability?: Observability | false;
    observeRequest?: (request: Request) => boolean;
    trustProxy?: string[] | 1;
    basePath?: string;
    auth?: EmbeddedAuthentication;
    surface?: 'auth' | 'app' | 'vault';
    authMode: 'managed';
    errorMode: 'inherited';
    helmetMode: 'inherited';
    exampleHarness?: boolean;
    backupObjects?: BackupObjects;
  }) => RequestHandler & { webPushEnabled?: boolean };
  authConfig: (input: {
    origin: string;
    rpId: string;
    singleOrigin?: true;
    destinations?: { app: string; vault: string };
    secret: string;
    googleClientId?: string;
    googleClientSecret?: string;
    totpKey?: string;
    nativeAppsJson?: string;
    androidPasskeyOrigins?: readonly string[];
  }) => unknown;
  createAuthentication: (input: {
    database: Database;
    pool: Pool;
    config: unknown;
    mail?: MailTransport;
    mailQueue?: MailQueue;
    realtimePublisher?: RealtimePublisher;
  }) => EmbeddedAuthentication;
};

export function resolveApiModule(namespace: unknown): ApiModule {
  if (!namespace || typeof namespace !== 'object') {
    throw new Error('api_module_invalid');
  }

  const candidate = 'default' in namespace ? namespace.default : namespace;

  if (
    !candidate ||
    typeof candidate !== 'object' ||
    !('createApp' in candidate) ||
    typeof candidate.createApp !== 'function' ||
    !('authConfig' in candidate) ||
    typeof candidate.authConfig !== 'function' ||
    !('createAuthentication' in candidate) ||
    typeof candidate.createAuthentication !== 'function'
  ) {
    throw new Error('api_module_invalid');
  }

  return candidate as ApiModule;
}

export async function loadApi(entry: URL): Promise<ApiModule> {
  if (entry.protocol !== 'file:' || !entry.pathname.endsWith('/app.js') || entry.search || entry.hash) {
    throw new Error('api_entry_invalid');
  }

  const namespace: unknown = await import(entry.href);

  return resolveApiModule(namespace);
}
