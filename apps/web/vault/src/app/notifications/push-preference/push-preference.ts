import { DOCUMENT } from '@angular/common';
import { Component, inject } from '@angular/core';

import { ClientDatabase } from '../../shared/db/database';

import { Button, Toggle } from '@visomi-stack/web-angular/app/ui';
import { PushPreferences } from '@visomi-stack/web-angular/app/notifications/push-preferences';

@Component({
  selector: 'app-push-preference',
  imports: [Button, Toggle],
  templateUrl: './push-preference.html',
})
export class PushPreference {
  private readonly database = inject(ClientDatabase);
  private readonly document = inject(DOCUMENT);

  protected readonly push = inject(PushPreferences);

  protected toggle(event: Event): void {
    event.preventDefault();
    this.push.toggle((ownerId, signal) => this.deviceId(ownerId, signal));
  }

  private async deviceId(ownerId: string, signal: AbortSignal): Promise<string | undefined> {
    try {
      const storage = await this.database.vault(ownerId, signal);

      try {
        const bindings = await storage.latestBindings(ownerId);
        const binding = bindings.find((item) => item.origin === this.document.location?.origin);

        return binding?.deviceId;
      } finally {
        storage.close();
      }
    } catch {
      // A session can subscribe before a vault device has been enrolled.
      return undefined;
    }
  }
}
