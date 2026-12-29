import { LOCALE_ID, REQUEST_CONTEXT, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { AuthLayout } from './auth-layout';

import { AuthNavigation } from '@visomi-stack/web-angular/app/auth/shared/navigation';

it.each([
  {
    origins: { mode: 'single', site: 'https://stack.example.test' },
    locale: 'en',
    labels: ['Privacy', 'Privacy policy'],
  },
  {
    origins: {
      mode: 'split',
      site: 'https://site.example.test',
      auth: 'https://auth.example.test',
      app: 'https://app.example.test',
      vault: 'https://vault.example.test',
    },
    locale: 'es-MX',
    labels: ['Privacidad', 'Política de privacidad'],
  },
])('links to the localized public policy in $origins.mode mode', async ({ origins, locale, labels }) => {
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: LOCALE_ID, useValue: locale },
      { provide: REQUEST_CONTEXT, useValue: { origins } },
      {
        provide: AuthNavigation,
        useValue: { notificationFailed: signal(false), link: () => '/app/en/privacy/settings' },
      },
    ],
  });

  const fixture = TestBed.createComponent(AuthLayout);

  await fixture.whenStable();

  const host: HTMLElement = fixture.nativeElement;
  const links = [...host.querySelectorAll<HTMLAnchorElement>('footer a')];

  expect(links.map((link) => link.textContent.trim())).toEqual(labels);
  expect(links[1].getAttribute('href')).toBe(`${origins.site}/${locale.slice(0, 2)}/privacy-policy/`);
});
