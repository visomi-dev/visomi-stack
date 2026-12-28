import { Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';

import { ExampleVaultPairingNotices } from '../../db/example-vault-pairing-notices';
import { vaultReviewParams } from '../../db/example-contracts';
import { VaultSession } from '../../shared/vault/vault-session';
import { VaultSyncStatus } from '../../shared/vault/vault-sync-status';
import { VaultSyncIndicator } from '../../shared/vault/vault-sync-indicator/vault-sync-indicator';

import { Hosts } from '@visomi-stack/web-angular/app/hosts';
import { AuthenticatedShell } from '@visomi-stack/web-angular/app/layouts/authenticated-shell/authenticated-shell';
import { DatabaseHttp } from '@visomi-stack/web-angular/app/shared/db/http';
import { Alert, Button, Link } from '@visomi-stack/web-angular/app/ui';

@Component({
  selector: 'app-vault-layout',
  imports: [AuthenticatedShell, Alert, Button, Link, RouterLink, VaultSyncIndicator],
  providers: [DatabaseHttp, ExampleVaultPairingNotices, VaultSession, VaultSyncStatus],
  templateUrl: './vault-layout.html',
})
export class VaultLayout {
  protected readonly vault = inject(VaultSession);
  protected readonly hosts = inject(Hosts);
  protected readonly pairings = inject(ExampleVaultPairingNotices);

  protected readonly canLockVault = computed(() =>
    this.vault.knownBindings().some((binding) => this.vault.canResume(binding)),
  );

  protected readonly reviewParams = vaultReviewParams;
}
