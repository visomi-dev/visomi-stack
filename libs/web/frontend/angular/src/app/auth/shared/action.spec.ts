import { DOCUMENT } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { Component, inject } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideRouter } from '@angular/router';

import { Hosts } from '../../hosts';
import { Session } from '../session/session';
import { BackupDisplay } from '../totp/backup-display/backup-display';

import { Action, errorMessage } from './action';
import { AuthNavigation } from './navigation';

@Component({
  imports: [BackupDisplay],
  providers: [Action],
  template: '<app-backup-display [codes]="[]" />',
})
class ActionOwner {
  readonly action = inject(Action);
}

it('distinguishes network failures from server unavailability without exposing internal details', () => {
  const internal = { error: 'synthetic_internal_error', message: 'synthetic private detail' };
  const network = errorMessage(new HttpErrorResponse({ status: 0, error: internal }));

  expect(network).toBe('We couldn’t connect to the sign-in service. Check your connection and try again.');

  for (const status of [500, 502, 503, 504]) {
    expect(errorMessage(new HttpErrorResponse({ status, error: internal }))).toBe(
      'Sign-in is temporarily unavailable. Try again later.',
    );
  }

  expect(errorMessage(new Error('authentication_unavailable'))).toBe(
    'Sign-in is temporarily unavailable. Try again later.',
  );
});

it.each([
  ['InvalidStateError', 'This device already has a passkey for this account.'],
  ['NotAllowedError', 'The passkey request didn’t complete.'],
  ['AbortError', 'The request was canceled.'],
  ['NotSupportedError', 'You can’t use a passkey in this browser or at this address.'],
  ['SecurityError', 'You can’t use a passkey in this browser or at this address.'],
])('maps %s to a safe passkey message', (name, message) => {
  const error = new DOMException('Synthetic private diagnostic', name);

  expect(errorMessage(error)).toContain(message);
  expect(errorMessage(error)).not.toContain(error.message);
});

beforeEach(() => {
  TestBed.configureTestingModule({
    providers: [provideRouter([]), { provide: Session, useValue: { full: () => true } }],
  });
});

it('isolates pending actions between screen instances and nested controls', async () => {
  const first = TestBed.createComponent(ActionOwner);
  const second = TestBed.createComponent(ActionOwner);

  await Promise.all([first.whenStable(), second.whenStable()]);

  const action = first.componentInstance.action;
  const other = second.componentInstance.action;
  const child = first.debugElement.query(By.directive(BackupDisplay)).injector.get(Action);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const work = action.run(() => gate, { name: 'passkey' });

  expect(action.busy()).toBe(true);
  expect(action.pending()).toBe('passkey');
  expect(other.busy()).toBe(false);
  expect(child.busy()).toBe(false);
  const duplicate = vi.fn();

  await action.run(duplicate, { name: 'retry' });

  expect(duplicate).not.toHaveBeenCalled();
  expect(action.pending()).toBe('passkey');
  child.setNotice('Synthetic child notice');
  expect(action.notice()).toBe('');
  release();

  await work;

  expect(action.busy()).toBe(false);
  expect(action.pending()).toBeNull();
  expect(child.notice()).toBe('Synthetic child notice');
});

it('ignores late failures and external callbacks after the owning screen is destroyed', async () => {
  const fixture = TestBed.createComponent(ActionOwner);

  await fixture.whenStable();

  const action = fixture.componentInstance.action;
  let fail!: (error: Error) => void;
  const gate = new Promise<void>((_resolve, reject) => {
    fail = reject;
  });
  const work = action.run(() => gate, { name: 'passkey' });

  fixture.destroy();
  action.setNotice('Synthetic stale notice');
  action.setError('Synthetic stale error');
  fail(new Error('synthetic-failure'));

  await work;

  expect(action.error()).toBe('');
  expect(action.notice()).toBe('');
  expect(action.errorFocus()).toBe(0);
});

it.each(['provider', 'passkey', 'verify'])(
  'keeps %s progress through document navigation while allowing completion callbacks to finish',
  async (name) => {
    TestBed.overrideProvider(Session, { useValue: { status: () => 'ready', full: () => true } });
    const navigate = vi.spyOn(TestBed.inject(Hosts), 'navigate').mockReturnValue(true);
    const fixture = TestBed.createComponent(ActionOwner);

    await fixture.whenStable();

    const action = fixture.componentInstance.action;
    const navigation = TestBed.inject(AuthNavigation);
    const view = TestBed.inject(DOCUMENT).defaultView!;
    const completed = vi.fn();

    await action.run(() => navigation.complete().then(completed), { name });

    expect(navigate).toHaveBeenCalledOnce();
    expect(completed).toHaveBeenCalledWith(true);
    expect(action.busy()).toBe(true);
    expect(action.pending()).toBe(name);

    view.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: false }));
    expect(action.pending()).toBe(name);

    view.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    expect(action.busy()).toBe(false);
    expect(action.pending()).toBeNull();
  },
);
