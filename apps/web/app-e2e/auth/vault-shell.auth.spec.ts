import { appPage, expect, openAccount, passkeySignup, test, vaultPage, virtualPasskey } from './support/fixtures';

test(
  'fits the unlock method buttons to the shared shell at desktop and mobile widths',
  { tag: '@vault-setup' },
  async ({ browserName, page }, info) => {
    // eslint-disable-next-line playwright/no-skipped-test
    test.skip(browserName !== 'chromium', 'Requires a Chromium virtual authenticator');

    await virtualPasskey(page);

    await passkeySignup(page);

    const viewports = [
      { width: 1280, height: 900 },
      { width: 375, height: 812 },
    ];
    const shell = page.locator('app-authenticated-shell');
    const setup = shell.getByRole('button', { name: 'Set up my vault', exact: true });

    for (const viewport of viewports) {
      await page.setViewportSize(viewport);

      await expect(shell.getByRole('heading', { name: 'Home', exact: true })).toBeVisible();

      await page.evaluate(() => document.fonts.ready);

      await page.screenshot({
        path: info.outputPath(`app-home-${viewport.width}x${viewport.height}.png`),
        animations: 'disabled',
      });
    }

    await page.goto(vaultPage('/en/'));

    for (const viewport of viewports) {
      await page.setViewportSize(viewport);

      await expect(setup).toBeVisible();

      await expect(
        shell
          .getByRole('navigation', { name: 'Primary navigation', exact: true })
          .getByRole('link', { name: 'Vault example', exact: true }),
      ).toHaveAttribute('aria-current', 'page');

      await expect(shell.getByRole('img', { name: 'Visomi Stack' })).toBeVisible();

      await page.evaluate(() => document.fonts.ready);

      await page.screenshot({
        path: info.outputPath(`vault-intro-${viewport.width}x${viewport.height}.png`),
        animations: 'disabled',
      });
    }

    const menu = await openAccount(page);

    await expect(menu.getByRole('link', { name: 'Account', exact: true })).toHaveAttribute(
      'href',
      appPage('/en/account'),
    );

    await page.getByRole('button', { name: 'Close navigation', exact: true }).click();

    await setup.click();

    const method = shell.getByRole('region', { name: 'Choose an unlock method', exact: true });

    for (const viewport of viewports) {
      await page.setViewportSize(viewport);

      await expect(method).toBeVisible();

      await expect(method.getByText('Step 1 of 3', { exact: true })).toBeVisible();

      await page.evaluate(() => document.fonts.ready);

      const content = await method.evaluate((element) => {
        const bounds = element.getBoundingClientRect();
        const css = getComputedStyle(element);

        return {
          left: bounds.left + parseFloat(css.paddingLeft) + parseFloat(css.borderLeftWidth),
          right: bounds.right - parseFloat(css.paddingRight) - parseFloat(css.borderRightWidth),
        };
      });

      for (const name of ['Set up with a passkey', 'Use a PIN instead']) {
        const button = method.getByRole('button', { name, exact: true });

        await expect(button).toBeVisible();

        const bounds = await button.boundingBox();

        expect(bounds!.x).toBeCloseTo(content.left);
        expect(bounds!.width).toBeCloseTo(content.right - content.left);
      }

      await page.screenshot({
        path: info.outputPath(`vault-step-1-${viewport.width}x${viewport.height}.png`),
        animations: 'disabled',
      });
    }
  },
);
