import type { Database } from '@visomi-stack/backend-db';

export async function readBlog<T>(
  { database }: App.Locals,
  query: (database: Database) => PromiseLike<T>,
): Promise<{ available: true; value: T } | { available: false }> {
  if (database) {
    try {
      const value = await query(database);

      return { available: true, value };
    } catch {
      // Keep connection and query details out of public responses and telemetry.
    }
  }

  return { available: false };
}
