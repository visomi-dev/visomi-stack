import { Component, afterNextRender, computed, effect, inject, signal } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { toSignal } from '@angular/core/rxjs-interop';
import { exampleVaultPairingLinkSchema } from '@visomi-stack/shared-db';

import { ExampleVaultDevices } from '../../../db/example-vault-devices/example-vault-devices';
import { exampleTargetSchema } from '../../../db/example-contracts';
import { ExampleVaultProfile } from '../../../db/example-vault-profile';

import { Hosts } from '@visomi-stack/web-angular/app/hosts';
import { NavigationHeading } from '@visomi-stack/web-angular/app/shared/navigation-heading';
import { Heading, Link } from '@visomi-stack/web-angular/app/ui';

@Component({
  selector: 'app-security',
  imports: [NavigationHeading, Heading, Link, RouterLink, ExampleVaultDevices],
  providers: [ExampleVaultProfile],
  templateUrl: './security.html',
})
export class Security {
  private readonly profile = inject(ExampleVaultProfile);
  private readonly route = inject(ActivatedRoute);

  private readonly params = toSignal(this.route.queryParamMap, { initialValue: this.route.snapshot.queryParamMap });
  private readonly rendered = signal(false);

  private readonly vaultProfile = signal<Awaited<ReturnType<ExampleVaultProfile['load']>>>(undefined);

  protected readonly hosts = inject(Hosts);

  protected readonly pairingBackedSample = computed(() => this.params().get('sample') === 'vault-backup');
  protected readonly pairingRelyingParty = computed(() => {
    const profile = this.vaultProfile();

    return profile && (this.pairingBackedSample() ? profile.objectBackups : profile.hybridHarness) ? profile.rpId : '';
  });
  protected readonly pairingTargets = computed(() => {
    const params = this.params();
    const target = exampleTargetSchema.safeParse({
      tenantId: params.get('tenantId'),
      scopeId: params.get('scopeId'),
      objectId: params.get('objectId'),
    });

    return target.success ? [target.data] : [];
  });
  protected readonly vaultPairingTarget = computed(() =>
    this.pairingBackedSample() ? this.pairingTargets()[0] : undefined,
  );
  protected readonly pairingRequestId = computed(() => {
    const target = this.pairingTargets()[0];
    const parsed = exampleVaultPairingLinkSchema.safeParse({ ...target, requestId: this.params().get('requestId') });

    return parsed.success && this.pairingBackedSample() ? parsed.data.requestId : undefined;
  });

  private readonly activatePairing = afterNextRender(() => this.rendered.set(true));

  private readonly verifyPairingProfile = effect((cleanup) => {
    if (!this.rendered() || !this.pairingTargets().length || this.vaultProfile()) {
      return;
    }

    const controller = new AbortController();

    cleanup(() => controller.abort());
    void this.profile.load().then((profile) => {
      if (!controller.signal.aborted) {
        this.vaultProfile.set(profile);
      }
    });
  });
}
