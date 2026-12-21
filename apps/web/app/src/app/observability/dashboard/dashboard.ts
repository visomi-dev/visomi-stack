import { DatePipe, DecimalPipe } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { afterNextRender, Component, computed, DestroyRef, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { firstValueFrom } from 'rxjs';

import { ObservabilityDashboardApi } from './dashboard-api';
import { ActivityTable } from './activity-table/activity-table';
import { FeatureCharts } from './feature-charts/feature-charts';

import { Session } from '@visomi-stack/web-angular/app/auth/session/session';
import { NavigationHeading } from '@visomi-stack/web-angular/app/shared/navigation-heading';
import {
  Skeleton,
  Alert,
  Button,
  BusyButton,
  Card,
  Code,
  Heading,
  Label,
  Select,
  Text,
} from '@visomi-stack/web-angular/app/ui';
import { BrowserTelemetry, measureFlow } from '@visomi-stack/web-angular/app/observability/browser-telemetry';
import {
  telemetryFeatures,
  telemetryWindowHours,
  telemetryWindows,
  type ObservabilitySnapshot,
  type TelemetryFailure,
  type TelemetryFeature,
  type TelemetryGroup,
  type TelemetrySelection,
} from '@visomi-stack/web-shared-observability';

@Component({
  selector: 'app-observability-dashboard',
  imports: [
    Skeleton,
    Alert,
    Button,
    BusyButton,
    Card,
    Code,
    Heading,
    Label,

    Select,
    Text,
    NavigationHeading,
    DatePipe,
    DecimalPipe,
    FeatureCharts,
    ActivityTable,
  ],
  templateUrl: './dashboard.html',
})
export class ObservabilityDashboard {
  private readonly api = inject(ObservabilityDashboardApi);
  private readonly destroy = inject(DestroyRef);
  private readonly session = inject(Session);
  private readonly telemetry = inject(BrowserTelemetry, { optional: true });

  private request = 0;

  protected readonly snapshot = signal<ObservabilitySnapshot | { state: 'denied' } | null>(null);
  protected readonly selection = signal<TelemetrySelection>({ window: '24h' });
  protected readonly operations = signal<string[]>([]);
  protected readonly example = signal<'idle' | 'running' | 'done' | 'error'>('idle');

  protected readonly usageByFeature = computed(() => {
    const result = this.snapshot();
    const features = new Map<TelemetryFeature, TelemetryGroup[]>();

    if (result?.state === 'ready') {
      for (const group of result.usage.groups) {
        const groups = features.get(group.feature) ?? [];

        groups.push(group);
        features.set(group.feature, groups);
      }
    }

    return [...features.entries()];
  });

  protected readonly features = telemetryFeatures;
  protected readonly windows = telemetryWindows;
  protected readonly windowHours = telemetryWindowHours;
  protected readonly featureLabels = {
    api: $localize`:@@observabilityFeatureApi:API`,
    app: $localize`:@@observabilityFeatureApp:Application`,
    auth: $localize`:@@observabilityFeatureAuth:Authentication`,
    blog: $localize`:@@observabilityFeatureBlog:Blog`,
    cloud: $localize`:@@observabilityFeatureCloud:Cloud example`,
    observability: $localize`:@@observabilityFeatureObservability:Observability`,
    mail: $localize`:@@observabilityFeatureMail:Mail`,
    realtime: $localize`:@@observabilityFeatureRealtime:Realtime`,
    site: $localize`:@@observabilityFeatureSite:Website`,
    vault: $localize`:@@observabilityFeatureVault:Vault`,
  } as const;
  protected readonly failureLabels = {
    error: $localize`:@@observabilityFailed:Error`,
    cancelled: $localize`:@@observabilityErrorCancelled:Cancelled`,
    unavailable: $localize`:@@observabilityErrorUnavailable:Unavailable`,
    internal: $localize`:@@observabilityErrorInternal:Internal error`,
    invalid_request: $localize`:@@observabilityErrorInvalidRequest:Invalid request`,
    unauthenticated: $localize`:@@observabilityErrorUnauthenticated:Unauthenticated`,
    forbidden: $localize`:@@observabilityErrorForbidden:Forbidden`,
    not_found: $localize`:@@observabilityErrorNotFound:Not found`,
    conflict: $localize`:@@observabilityErrorConflict:Conflict`,
    rate_limited: $localize`:@@observabilityErrorRateLimited:Rate limited`,
    rejected: $localize`:@@observabilityRejected:Rejected`,
  } satisfies Record<TelemetryFailure['category'], string>;

  protected changeWindow(value: string): void {
    const window = this.windows.find((candidate) => candidate === value);

    if (!window) {
      return;
    }

    this.selection.update((selection) => ({ ...selection, window }));
    void this.refresh();
  }

  protected changeFeature(value: string): void {
    const feature = this.features.find((candidate) => candidate === value);

    this.operations.set([]);
    this.selection.update(({ window }) => ({ window, feature }));
    void this.refresh();
  }

  protected changeOperation(value: string): void {
    this.selection.update((selection) => ({ ...selection, operation: value || undefined }));
    void this.refresh();
  }

  protected async refresh(): Promise<void> {
    const request = ++this.request;

    this.snapshot.set(null);

    try {
      const result = await firstValueFrom(this.api.snapshot(this.selection()).pipe(takeUntilDestroyed(this.destroy)));

      if (request === this.request) {
        this.snapshot.set(result);

        if (result.state === 'ready') {
          // Keep the selected operation available when the next window returns zero matches.
          const selected = this.selection().operation;

          this.operations.set(
            selected && !result.backend.operations.includes(selected)
              ? [...result.backend.operations, selected]
              : result.backend.operations,
          );
        }
      }
    } catch (error) {
      if (request !== this.request) {
        return;
      }

      if (error instanceof HttpErrorResponse && (error.status === 401 || error.status === 403)) {
        this.snapshot.set({ state: 'denied' });
        this.operations.set([]);
        void this.session.load(true);
      } else {
        this.snapshot.set({ state: 'query_error' });
      }
    }
  }

  protected async runExample(): Promise<void> {
    if (this.example() === 'running') {
      return;
    }

    this.example.set('running');

    try {
      await measureFlow(this.telemetry, 'telemetry_example', async () => {
        const result = await firstValueFrom(this.api.example().pipe(takeUntilDestroyed(this.destroy)), {
          defaultValue: undefined,
        });

        if (!result) {
          throw new DOMException('Navigation cancelled', 'AbortError');
        }
      });

      this.example.set('done');
    } catch {
      this.example.set('error');
    }
  }

  private readonly loadSnapshot = afterNextRender(() => void this.refresh());
}
