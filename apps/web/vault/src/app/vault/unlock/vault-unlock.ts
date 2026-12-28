import { DOCUMENT } from '@angular/common';
import { afterRenderEffect, Component, computed, inject, signal, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';

import { ExampleWorkspace } from '../../db/example-workspace';

import { Hosts } from '@visomi-stack/web-angular/app/hosts';
import { NavigationHeading } from '@visomi-stack/web-angular/app/shared/navigation-heading';
import { busyIndicator } from '@visomi-stack/web-angular/app/ui/feedback/busy-indicator';
import {
  Loader,
  Skeleton,
  Button,
  BusyButton,
  Card,
  Field,
  Heading,
  Link,
  PinInput,
  Text,
} from '@visomi-stack/web-angular/app/ui';

@Component({
  selector: 'app-vault-unlock',
  imports: [
    Loader,
    Skeleton,
    Button,
    BusyButton,
    Card,
    Field,
    Heading,
    Link,
    NavigationHeading,
    PinInput,
    RouterLink,
    Text,
  ],
  templateUrl: './vault-unlock.html',
})
export class VaultUnlock {
  private readonly document = inject(DOCUMENT);

  private readonly pin = viewChild(PinInput);

  protected readonly hosts = inject(Hosts);

  protected readonly pending = signal<'passkey' | 'pin' | null>(null);

  protected readonly pinSpinner = busyIndicator(computed(() => this.pending() === 'pin'));

  readonly workspace = inject(ExampleWorkspace);

  protected async unlock(method: 'passkey' | 'pin'): Promise<void> {
    if (this.workspace.busy() || this.pending()) {
      return;
    }

    this.pending.set(method);

    try {
      await (method === 'pin' ? this.workspace.unlockWithPin() : this.workspace.unlock());
    } finally {
      this.pending.set(null);
    }
  }

  private readonly refocusAfterUnlockError = afterRenderEffect({
    write: () => {
      const pin = this.pin();

      if (
        pin &&
        !this.workspace.busy() &&
        this.workspace.notice() &&
        this.document.activeElement === this.document.body
      ) {
        pin.focus();
      }
    },
  });
}
