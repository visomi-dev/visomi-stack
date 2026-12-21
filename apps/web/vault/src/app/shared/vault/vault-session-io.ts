import { VaultError, type WrappedKey, type WrappingContext } from '@visomi-stack/shared-db';

import type { ClientDatabase } from '../db/database';

export type ReadVaultBinding = (
  storage: Awaited<ReturnType<ClientDatabase['vault']>>,
  ownerId: string,
) => Promise<WrappedKey | undefined> | undefined;

export async function readVaultBinding({
  database,
  read,
  ownerId,
  signal,
  browser,
  current,
}: {
  database: ClientDatabase;
  read: ReadVaultBinding;
  ownerId: string;
  signal: AbortSignal;
  browser: boolean;
  current: () => boolean;
}): Promise<WrappingContext | undefined> {
  if (!browser) {
    throw new VaultError('unavailable');
  }

  const storage = await database.vault(ownerId, signal);

  try {
    const wrapped = await read(storage, ownerId);

    assertCurrent(current);

    return wrapped?.context;
  } finally {
    storage.close();
  }
}

export async function readVaultText(
  work: Promise<Uint8Array>,
  current: () => boolean,
  display?: (value: string) => void,
): Promise<void> {
  const bytes = await work;

  try {
    assertCurrent(current);
    display?.(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } finally {
    bytes.fill(0);
  }
}

export async function writeVaultText<T>(
  value: string,
  work: (bytes: Uint8Array) => Promise<T>,
  current: () => boolean,
): Promise<T> {
  const bytes = new TextEncoder().encode(value);

  try {
    const result = await work(bytes);

    assertCurrent(current);

    return result;
  } finally {
    bytes.fill(0);
  }
}

function assertCurrent(current: () => boolean): void {
  if (!current()) {
    throw new VaultError('stale-operation');
  }
}
