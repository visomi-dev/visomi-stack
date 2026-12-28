import { readMailCode } from '@visomi-stack/dev-testing';

import { expect } from '../fixtures/http';

export async function waitForCode(email: string, subject: string) {
  let code: string | undefined;

  await expect
    .poll(
      async () => {
        try {
          const received = await readMailCode(email, subject);

          code = received;

          return true;
        } catch (error) {
          if (
            (error as NodeJS.ErrnoException).code === 'ENOENT' ||
            (error as Error).message === 'synthetic_mail_not_found'
          ) {
            return false;
          }

          throw error;
        }
      },
      { timeout: 10_000 },
    )
    .toBe(true);

  return code!;
}
