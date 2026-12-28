import type { CanDeactivateFn } from '@angular/router';

import { isVaultPath } from '@visomi-stack/web-shared-observability';

type DraftOwner = { canLeave: () => boolean };

export const confirmVaultExit: CanDeactivateFn<DraftOwner | null> = (component, _route, current, next) =>
  !component || !isVaultPath(current.url) || isVaultPath(next.url) || component.canLeave();
