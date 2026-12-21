import { Component, computed, inject } from '@angular/core';
import { RouterLink, RouterOutlet } from '@angular/router';

import { ExampleVaultPairingNotices } from '../../db/example-vault-pairing-notices';
import { vaultReviewParams } from '../../db/example-contracts';
import { VaultSession } from '../../shared/vault/vault-session';
import { VaultSyncIndicator } from '../../shared/vault/vault-sync-indicator/vault-sync-indicator';

import { Action } from '@visomi-stack/web-angular/app/auth/shared/action';
import { AuthFeedback } from '@visomi-stack/web-angular/app/auth/shared/feedback/feedback';
import { AuthHttp } from '@visomi-stack/web-angular/app/auth/shared/http';
import { AuthNavigation } from '@visomi-stack/web-angular/app/auth/shared/navigation';
import { Logout } from '@visomi-stack/web-angular/app/auth/session/logout';
import { Session } from '@visomi-stack/web-angular/app/auth/session/session';
import { LanguageSwitcher } from '@visomi-stack/web-angular/app/i18n/language-switcher/language-switcher';
import { DatabaseHttp } from '@visomi-stack/web-angular/app/shared/db/http';
import { Alert, Button, BusyButton, Link, ThemeSwitcher } from '@visomi-stack/web-angular/app/ui';

@Component({
  selector: 'app-vault-layout',
  imports: [
    Alert,
    AuthFeedback,
    Button,
    BusyButton,
    Link,
    LanguageSwitcher,
    RouterLink,
    RouterOutlet,
    ThemeSwitcher,
    VaultSyncIndicator,
  ],
  providers: [Action, AuthHttp, Logout, DatabaseHttp, ExampleVaultPairingNotices],
  templateUrl: './vault-layout.html',
})
export class VaultLayout {
  protected readonly navigation = inject(AuthNavigation);
  protected readonly session = inject(Session);
  protected readonly signOut = inject(Logout);
  protected readonly action = inject(Action);
  protected readonly vault = inject(VaultSession);
  protected readonly pairings = inject(ExampleVaultPairingNotices);

  protected readonly canLockVault = computed(() =>
    this.vault.knownBindings().some((binding) => this.vault.canResume(binding)),
  );

  protected readonly reviewParams = vaultReviewParams;
}
