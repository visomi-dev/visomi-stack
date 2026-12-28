import { devices, type Page, type Response } from '@playwright/test';
import { readMailCode } from '@visomi-stack/dev-testing';

import {
  address,
  appPage,
  authPage,
  completePasswordSignup,
  expect,
  logout,
  passwordStart,
  sitePage,
  test,
  vaultPage,
} from '../support/fixtures';

test.use({ viewport: devices['iPhone 13'].viewport });

const locales = [
  ['en', 'en-US'],
  ['es', 'es'],
] as const;

type PolicyViolation = {
  effectiveDirective: string;
  blockedURI: string;
  tagName: string | null;
  hasStyleAttribute: boolean;
};

test(
  'enters from the site and restores localized single-origin pages on mobile',
  {
    tag: ['@pwd-auth', '@session', '@site'],
  },
  async ({ page, browserName }) => {
    test.slow();
    const violations: PolicyViolation[] = [];
    const foreign: string[] = [];
    const origin = new URL(sitePage('/en/')).origin;

    await page.exposeFunction('recordPolicyViolation', (violation: PolicyViolation) => {
      violations.push(violation);
    });

    await page.addInitScript(() => {
      const browser = window as typeof window & {
        recordPolicyViolation: (violation: PolicyViolation) => Promise<void>;
      };

      document.addEventListener(
        'securitypolicyviolation',
        (event) => {
          const [target] = event.composedPath();
          const element = target instanceof Element ? target : null;

          void browser.recordPolicyViolation({
            effectiveDirective: event.effectiveDirective,
            blockedURI: event.blockedURI,
            tagName: element?.tagName ?? null,
            hasStyleAttribute: element?.hasAttribute('style') ?? false,
          });
        },
        { capture: true },
      );
    });

    page.on('request', (request) => {
      const url = new URL(request.url());

      if (['http:', 'https:'].includes(url.protocol) && url.origin !== origin) {
        foreign.push(url.origin);
      }
    });

    await openWithPolicy(page, sitePage('/en/'), false);

    const openApp = page.locator('footer').getByRole('link', { name: 'Open app', exact: true });

    await expect(openApp).toHaveAttribute('href', '/app/en/');

    await openApp.click();

    await expect(page).toHaveURL(authPage('/en/sign-in?returnTo=%2Fhome'));

    await page.getByRole('link', { name: 'Create an account', exact: true }).click();

    await page.getByRole('link', { name: 'Create an account with a password', exact: true }).click();

    await expect(page.getByRole('heading', { name: 'Create your account', level: 1, exact: true })).toBeVisible();

    const email = address();

    await completePasswordSignup(page, email);

    await expect(page).toHaveURL(appPage('/en/home'));

    const home = await page.reload();

    tightPolicy(home, true);

    await expect(page.getByRole('heading', { name: 'Home', exact: true })).toBeVisible();

    await logout(page);

    await expect(page).toHaveURL(/^.*\/app\/en\/auth\/sign-in(?:\?|$)/);

    await passwordStart(page, email);

    const code = await readMailCode(email);

    await page.getByLabel('Verification code', { exact: true }).fill(code);

    await expect(page).toHaveURL(appPage('/en/home'));

    for (const [locale, language] of locales) {
      await openWithPolicy(page, appPage(`/${locale}/security`));

      await expect(page.locator('html')).toHaveAttribute('lang', language);

      await expect(
        page.getByRole('heading', { name: locale === 'en' ? 'Security' : 'Seguridad', exact: true }),
      ).toBeVisible();

      await openWithPolicy(page, vaultPage(`/${locale}/`));

      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();

      await expect(page.locator('html')).toHaveAttribute('lang', language);
    }

    await page.goto(appPage('/en/home'));

    await logout(page);

    for (const [locale, language] of locales) {
      await openWithPolicy(page, authPage(`/${locale}/sign-in`));

      await expect(page.locator('html')).toHaveAttribute('lang', language);

      await expect(page.getByRole('main').getByRole('heading', { level: 1 })).toBeVisible();
    }

    // WebKit reports its own styling on native selects without a style attribute.
    const unexpectedViolations = violations.filter(
      ({ effectiveDirective, tagName, hasStyleAttribute }) =>
        !(
          browserName === 'webkit' &&
          effectiveDirective === 'style-src-attr' &&
          tagName === 'SELECT' &&
          !hasStyleAttribute
        ),
    );

    expect(unexpectedViolations).toEqual([]);
    expect(foreign).toEqual([]);
  },
);

async function openWithPolicy(page: Page, url: string, application = true): Promise<void> {
  const response = await page.goto(url);

  tightPolicy(response, application);
}

function tightPolicy(response: Response | null, application: boolean): void {
  expect(response?.status()).toBe(200);
  const csp = response!.headers()['content-security-policy'];

  expect(csp).toContain("font-src 'self'");
  const sources = csp.split(';').flatMap((directive) => directive.trim().split(/\s+/).slice(1));

  expect(
    sources.filter((source) => !/^(?:'self'|'none'|'nonce-[\w+/=-]+'|'wasm-unsafe-eval'|data:|blob:)$/.test(source)),
  ).toEqual([]);
  expect(csp.includes("'wasm-unsafe-eval'")).toBe(application);
}
