import { HttpErrorResponse } from '@angular/common/http';
import { Service, inject } from '@angular/core';
import { Router, type UrlTree } from '@angular/router';
import { VaultError } from '@visomi-stack/shared-db';

import type { ExampleTarget } from '../../example-contracts';

import { Hosts } from '@visomi-stack/web-angular/app/hosts';

@Service({ autoProvided: false })
export class VaultExampleNavigation {
  private readonly hosts = inject(Hosts);
  private readonly router = inject(Router);

  private destination: { tree: UrlTree; target: ExampleTarget } | undefined;
  private viewNavigationId: number | undefined;

  async linkDeviceIfRequired(error: unknown, queryParams: (ExampleTarget & { sample?: string }) | null): Promise<void> {
    const needsDevice =
      error instanceof HttpErrorResponse
        ? error.status === 403 && error.error?.error === 'device_approval_required'
        : error instanceof VaultError && error.code === 'device-approval-required';

    if (queryParams && needsDevice) {
      await this.router.navigate([this.hosts.vaultPath('/security')], { queryParams });
    }
  }

  async switchView(locked: boolean, target: ExampleTarget): Promise<void> {
    const path = locked ? this.hosts.vaultPath('/unlock') : this.hosts.vaultPath('/');
    const tree = this.router.createUrlTree([path], { queryParams: target });
    const destination = { tree, target };

    this.destination = destination;

    try {
      await this.router.navigateByUrl(tree, { replaceUrl: true });
    } finally {
      if (this.destination === destination) {
        this.destination = undefined;
      }
    }
  }

  acceptView(target: ExampleTarget | null, eligible: boolean): boolean {
    const navigation = this.router.currentNavigation();
    const destination = this.destination;

    if (
      !eligible ||
      !navigation ||
      destination?.target !== target ||
      destination.tree.toString() !== navigation.extractedUrl.toString()
    ) {
      return false;
    }

    // A prepared navigation may reuse only the already authorized target for this navigation ID.
    this.viewNavigationId = navigation.id;

    return true;
  }

  preservesTarget(id: number): boolean {
    return id === this.viewNavigationId;
  }
}
