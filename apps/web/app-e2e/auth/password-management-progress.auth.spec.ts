/* eslint playwright/expect-expect: ["warn", {
  "assertFunctionNames": ["expect", "checkBusy", "checkAutomaticBusy"]
}] */

import { authPage, password, signup, test } from './support/fixtures';
import { checkBusy, describeFormProgress } from './support/form-progress';

describeFormProgress((locale) => {
  test('reauthentication marks only the password submit button', { tag: '@pwd-auth' }, async ({ page }) => {
    await signup(page);

    await page.goto(authPage(`/${locale}/reauthenticate`));

    await page.locator('#reauth-password').fill(password);

    await checkBusy(page, page.locator('button[type="submit"]'), 'reauth/password/start', 'reauth-busy.png');
  });

  test('password changes keep progress in the save button', { tag: '@pwd-auth' }, async ({ page }) => {
    await signup(page);

    await page.goto(`/${locale}/security/password`);

    await page.locator('#manage-password').fill(password);

    const save = page.getByRole('button', {
      name: locale === 'es' ? 'Guardar contraseña' : 'Save password',
      exact: true,
    });

    await checkBusy(page, save, 'password/change', 'password-change-busy.png');
  });
});
