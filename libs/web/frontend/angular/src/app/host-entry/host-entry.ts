import { Component, afterNextRender, inject } from '@angular/core';
import { ActivatedRoute } from '@angular/router';

import { AuthNavigation } from '../auth/shared/navigation';

@Component({
  selector: 'app-host-entry',
  template: `<p role="status" i18n="@@authSessionUnavailable">
    Your session changed or we couldn’t verify it. Sign in again to continue.
  </p>`,
})
export class HostEntry {
  private readonly route = inject(ActivatedRoute);
  private readonly navigation = inject(AuthNavigation);

  private readonly open = afterNextRender(() => {
    this.navigation.openAuth(this.route.snapshot.data['path'], this.navigation.returnPath() ?? undefined);
  });
}
