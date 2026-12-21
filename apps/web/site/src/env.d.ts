import type { Database } from '@visomi-stack/backend-db';

declare global {
  namespace App {
    // Astro's adapter augments this interface with request locals.
    // eslint-disable-next-line @typescript-eslint/consistent-type-definitions
    interface Locals {
      database?: Database;
      cspNonce?: string;
      appOrigin?: string;
      authOrigin?: string;
    }
  }
}
