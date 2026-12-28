import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { ExampleWorkspace } from '../example-workspace';

import { DatabaseExample } from './example';

async function openAccessReview(pendingHeading: 'missing' | 'unfocusable' = 'missing') {
  const epoch = signal(1);
  const hasMember = signal(true);
  const busy = signal(false);
  const vaultReady = signal(true);
  const headingTabIndex = signal<number | null>(-1);

  TestBed.configureTestingModule({
    providers: [
      {
        provide: ExampleWorkspace,
        useValue: {
          busy,
          backedSample: true,
          vaultReady,
          headingTabIndex,
          changeMembership: async () => {
            hasMember.set(false);
            headingTabIndex.set(null);
            vaultReady.set(pendingHeading === 'unfocusable');

            return true;
          },
          pinSetupSelected: () => false,
          privateResource: {
            membership: () =>
              hasMember()
                ? {
                    registry: { devices: [] },
                    verified: { head: { pin: { epoch: epoch(), checkpoint: 'synthetic-checkpoint' } } },
                  }
                : null,
          },
        },
      },
    ],
  }).overrideComponent(DatabaseExample, {
    set: {
      template: `
        <button id="other-control">Other control</button>
        @if (workspace.vaultReady()) {
          @for (tabIndex of [workspace.headingTabIndex()]; track tabIndex) {
            <h2 #accessHeading [attr.tabindex]="tabIndex">Vault access</h2>
          }
        }
        @if (workspace.privateResource.membership(); as access) {
          @for (revision of [access.verified.head.pin.epoch]; track revision) {
            <button
              id="vault-revoke-other-device"
              #accessTrigger
              (click)="reviewAccess(accessTrigger, 'other-device')"
            >Revoke device</button>
          }
        }
        <dialog
          appUI
          #accessDialog="appUIDialog"
          (cancel)="cancelAccess($event)"
        >
          <button>Cancel</button>
          <button id="confirm-revocation" (click)="confirmAccess(accessDialog)">Confirm</button>
        </dialog>
      `,
    },
  });

  const fixture = TestBed.createComponent(DatabaseExample);

  await fixture.whenStable();

  const host: HTMLElement = fixture.nativeElement;
  const original = host.querySelector<HTMLButtonElement>('#vault-revoke-other-device')!;
  const dialog = host.querySelector('dialog')!;
  const showModal = vi.fn(() => dialog.setAttribute('open', ''));
  const close = vi.fn(() => dialog.removeAttribute('open'));

  Object.defineProperties(dialog, { showModal: { value: showModal }, close: { value: close } });
  original.click();

  await fixture.whenStable();

  expect(showModal).toHaveBeenCalledOnce();

  return { fixture, host, original, dialog, close, busy, epoch, hasMember, vaultReady, headingTabIndex };
}

async function confirmRevocation(pendingHeading: 'missing' | 'unfocusable') {
  const { fixture, host, dialog, close, vaultReady, headingTabIndex } = await openAccessReview(pendingHeading);
  const confirm = dialog.querySelector<HTMLButtonElement>('#confirm-revocation')!;

  close.mockImplementationOnce(() => {
    confirm.blur();
    dialog.removeAttribute('open');
  });

  confirm.focus();
  confirm.click();

  await fixture.whenStable();

  expect(close).toHaveBeenCalledOnce();
  expect(dialog.open).toBe(false);
  const heading = host.querySelector('h2');

  expect(heading !== null).toBe(pendingHeading === 'unfocusable');
  expect(heading?.hasAttribute('tabindex') ?? false).toBe(false);
  expect(host.ownerDocument.activeElement).toBe(host.ownerDocument.body);

  return {
    fixture,
    host,
    vaultReady,
    showFocusableHeading: () => {
      headingTabIndex.set(-1);
      vaultReady.set(true);
    },
  };
}

it.each([true, false])('restores focus after Escape with the invoking member present = %s', async (present) => {
  const { fixture, host, original, dialog, close, busy, epoch, hasMember } = await openAccessReview();

  busy.set(true);
  epoch.set(2);
  hasMember.set(present);

  await fixture.whenStable();

  const cancel = dialog.querySelector('button')!;
  const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });

  expect(original.isConnected).toBe(false);
  cancel.focus();
  cancel.dispatchEvent(escape);

  await fixture.whenStable();

  expect(escape.defaultPrevented).toBe(true);
  expect(close).toHaveBeenCalledOnce();
  expect(dialog.open).toBe(false);
  const target = host.querySelector(present ? '#vault-revoke-other-device' : 'h2');

  expect(target).toBeTruthy();
  expect(host.ownerDocument.activeElement).toBe(target);
});

describe.each(['missing', 'unfocusable'] as const)('with the Vault access heading initially %s', (pendingHeading) => {
  it('focuses the Vault access heading when it renders after confirming a revocation', async () => {
    const { fixture, host, showFocusableHeading } = await confirmRevocation(pendingHeading);

    showFocusableHeading();

    await fixture.whenStable();

    const heading = host.querySelector('h2');

    expect(heading).toBeTruthy();
    expect(host.ownerDocument.activeElement).toBe(heading);
  });

  it('keeps user focus when the Vault access heading renders and drops the pending request', async () => {
    const { fixture, host, vaultReady, showFocusableHeading } = await confirmRevocation(pendingHeading);
    const other = host.querySelector<HTMLButtonElement>('#other-control')!;

    other.focus();
    showFocusableHeading();

    await fixture.whenStable();

    expect(host.querySelector('h2')).toBeTruthy();
    expect(host.ownerDocument.activeElement).toBe(other);

    vaultReady.set(false);

    await fixture.whenStable();

    expect(host.querySelector('h2')).toBeNull();
    other.blur();
    showFocusableHeading();

    await fixture.whenStable();

    expect(host.querySelector('h2')).toBeTruthy();
    expect(host.ownerDocument.activeElement).toBe(host.ownerDocument.body);
  });
});
