import { Component, inject } from '@angular/core';

import { ExampleAvailability } from '../../db/example-availability';

import { AuthenticatedShell } from '@visomi-stack/web-angular/app/layouts/authenticated-shell/authenticated-shell';
import { DatabaseHttp } from '@visomi-stack/web-angular/app/shared/db/http';

@Component({
  selector: 'app-authenticated-layout',
  imports: [AuthenticatedShell],
  providers: [DatabaseHttp, ExampleAvailability],
  template: '<app-authenticated-shell [cloud]="examples.enabled()" />',
})
export class AuthenticatedLayout {
  protected readonly examples = inject(ExampleAvailability);
}
