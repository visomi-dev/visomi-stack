import { DatePipe, DecimalPipe } from '@angular/common';
import { Component, computed, resource, signal } from '@angular/core';
import { RouterLink } from '@angular/router';

import { CheckBatches } from './check-batches/check-batches';

import { NavigationHeading } from '@visomi-stack/web-angular/app/shared/navigation-heading';
import {
  Skeleton,
  Alert,
  Badge,
  Button,
  Card,
  Heading,
  LineChart,
  LinkButton,
  Table,
  Text,
} from '@visomi-stack/web-angular/app/ui';

@Component({
  selector: 'app-private-home',
  imports: [
    Skeleton,
    NavigationHeading,
    Alert,
    Badge,
    Button,
    Card,
    CheckBatches,
    Heading,
    LineChart,
    LinkButton,

    Table,
    Text,
    RouterLink,
    DatePipe,
    DecimalPipe,
  ],
  templateUrl: './home.html',
})
export class Home {
  protected readonly period = signal<7 | 14>(14);

  protected readonly sample = resource({
    id: 'example-dashboard-checks',
    loader: async () => {
      const { sampleDays } = await import('./sample-checks');

      return sampleDays;
    },
  });
  protected readonly days = computed(() => (this.sample.hasValue() ? this.sample.value().slice(-this.period()) : []));
  protected readonly batches = computed(() => this.days().flatMap(({ batches }) => batches));
  protected readonly total = computed(() => this.days().reduce((sum, day) => sum + day.total, 0));
  protected readonly passed = computed(() => this.days().reduce((sum, day) => sum + day.passed, 0));
  protected readonly failed = computed(() => this.total() - this.passed());
  protected readonly series = computed(() => this.days().map(({ total }) => total));
  protected readonly peak = computed(() => Math.max(0, ...this.series()));

  protected readonly checkLabels = [
    $localize`:@@exampleChecksRun:Checks run`,
    $localize`:@@exampleChecksPassed:Passed`,
    $localize`:@@exampleChecksFailed:Failed`,
  ];
  protected readonly placeholderRows = Array.from({ length: 14 });
}
