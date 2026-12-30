import { Component, inject } from '@angular/core';

import { PushPreference } from './push-preference/push-preference';

import { PushPreferences } from '@visomi-stack/web-angular/app/notifications/push-preferences';
import { NavigationHeading } from '@visomi-stack/web-angular/app/shared/navigation-heading';
import { Heading } from '@visomi-stack/web-angular/app/ui';

@Component({
  selector: 'app-notifications',
  imports: [Heading, NavigationHeading, PushPreference],
  templateUrl: './notifications.html',
})
export class Notifications {
  protected readonly push = inject(PushPreferences);
}
