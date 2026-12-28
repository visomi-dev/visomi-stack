import { ActivatedRoute } from '@angular/router';
import type { ElementRef } from '@angular/core';
import {
  Component,
  afterRenderEffect,
  computed,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';

import { Button, BusyButton, Skeleton } from '../../../ui';
import type { Pending, SessionView } from '../../session/models';
import { Action } from '../../shared/action';
import { AuthFeedback } from '../../shared/feedback/feedback';
import { AuthHttp } from '../../shared/http';
import { Google } from '../google';

@Component({
  selector: 'app-google-button',
  imports: [Button, BusyButton, AuthFeedback, Skeleton],
  providers: [Action, AuthHttp, Google],
  host: { class: 'flex w-full max-w-[400px] min-w-0 flex-col gap-3 self-center' },
  templateUrl: './google-button.html',
})
export class GoogleButton {
  private readonly google = inject(Google);

  private readonly initializing = signal(true);

  private readonly button = viewChild.required<ElementRef<HTMLElement>>('button');

  protected readonly submitted = signal(false);

  readonly action = inject(Action);

  readonly checking = input(false);

  protected readonly loading = computed(
    () =>
      !this.action.error() &&
      (this.checking() ||
        this.initializing() ||
        this.action.pending() === 'load' ||
        this.action.pending() === 'retry' ||
        this.google.rendering()),
  );

  protected readonly single = this.google.single;
  protected readonly redirectResult = this.single
    ? inject(ActivatedRoute).snapshot.queryParamMap.get('googleResult')
    : null;

  readonly intent = input<'login' | 'link' | 'reauth'>('login');
  readonly signup = input(false);
  readonly disabled = input(false);
  readonly completed = output<SessionView | (Pending & { factor: 'email' })>();
  readonly processing = output<boolean>();

  readonly pending = signal(false);

  render(retry = false): void {
    this.initializing.set(false);
    this.submitted.set(false);

    void this.action.run(
      () =>
        this.google.button(this.button().nativeElement, this.intent(), {
          complete: (result) => {
            this.submitted.set(true);
            this.completed.emit(result);

            if (this.intent() === 'link' && 'access' in result) {
              this.render();
            }
          },
          failed: (error) => {
            void this.action.load(async () => {
              throw error;
            });
          },
          allowed: () => !this.disabled(),
          processing: (active) => {
            this.pending.set(active);
            this.processing.emit(active);
          },
        }),
      { name: retry ? 'retry' : 'load' },
    );
  }

  protected redirect(): void {
    void this.action.run(() => this.google.redirect(this.intent(), this.signup()), { name: 'redirect' });
  }

  private readonly initialize = afterRenderEffect(() => {
    if (!this.single && !this.checking()) {
      untracked(() => this.render());
    }
  });
}
