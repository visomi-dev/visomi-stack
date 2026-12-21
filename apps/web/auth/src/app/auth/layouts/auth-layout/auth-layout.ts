import { Component, inject } from '@angular/core';
import { RouterOutlet } from '@angular/router';

import { Hosts } from '@visomi-stack/web-angular/app/hosts';
import { Journey } from '@visomi-stack/web-angular/app/auth/shared/journey';
import { AuthNavigation } from '@visomi-stack/web-angular/app/auth/shared/navigation';
import { Alert, Card, ThemeSwitcher } from '@visomi-stack/web-angular/app/ui';
import { LanguageSwitcher } from '@visomi-stack/web-angular/app/i18n/language-switcher/language-switcher';
import { BrowserPrivacy } from '@visomi-stack/web-angular/app/observability/browser-privacy/browser-privacy';
import { ConsentNotice } from '@visomi-stack/web-angular/app/observability/consent-notice/consent-notice';
import { PrivacyLink } from '@visomi-stack/web-angular/app/observability/privacy-link/privacy-link';

@Component({
  selector: 'app-auth-layout',
  providers: [Journey],
  imports: [ConsentNotice, PrivacyLink, BrowserPrivacy, RouterOutlet, ThemeSwitcher, LanguageSwitcher, Alert, Card],
  templateUrl: './auth-layout.html',
})
export class AuthLayout {
  protected readonly site = inject(Hosts).origins?.site ?? '/';

  readonly navigation = inject(AuthNavigation);
}
