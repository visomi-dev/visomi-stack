import { Component, LOCALE_ID, inject } from '@angular/core';
import { RouterOutlet } from '@angular/router';

import { Hosts } from '@visomi-stack/web-angular/app/hosts';
import { Journey } from '@visomi-stack/web-angular/app/auth/shared/journey';
import { AuthNavigation } from '@visomi-stack/web-angular/app/auth/shared/navigation';
import { Alert, Card, Link, ThemeSwitcher } from '@visomi-stack/web-angular/app/ui';
import { LanguageSwitcher } from '@visomi-stack/web-angular/app/i18n/language-switcher/language-switcher';
import { BrowserPrivacy } from '@visomi-stack/web-angular/app/observability/browser-privacy/browser-privacy';
import { ConsentNotice } from '@visomi-stack/web-angular/app/observability/consent-notice/consent-notice';
import { PrivacyLink } from '@visomi-stack/web-angular/app/observability/privacy-link/privacy-link';
import { browserPrivacyCopy } from '@visomi-stack/web-shared-observability';

@Component({
  selector: 'app-auth-layout',
  providers: [Journey],
  imports: [
    ConsentNotice,
    PrivacyLink,
    BrowserPrivacy,
    RouterOutlet,
    ThemeSwitcher,
    LanguageSwitcher,
    Alert,
    Card,
    Link,
  ],
  templateUrl: './auth-layout.html',
})
export class AuthLayout {
  private readonly siteOrigin = inject(Hosts).origins?.site;
  private readonly locale = inject(LOCALE_ID).startsWith('es') ? 'es' : 'en';

  protected readonly site = this.siteOrigin ?? '/';
  protected readonly privacyPolicyUrl = `${this.siteOrigin ?? ''}/${this.locale}/privacy-policy/`;
  protected readonly privacyPolicyLabel = browserPrivacyCopy[this.locale].policy;

  readonly navigation = inject(AuthNavigation);
}
