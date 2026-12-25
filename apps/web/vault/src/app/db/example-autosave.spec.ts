import { Component, REQUEST_CONTEXT, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { NavigationEnd, provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { syntheticHybridPolicy, type WrappingContext } from '@visomi-stack/shared-db';
import { filter, firstValueFrom } from 'rxjs';

import { ClientDatabase } from '../shared/db/database';
import { VaultSession } from '../shared/vault/vault-session';
import { VaultUnlock } from '../vault/unlock/vault-unlock';

import { exampleLocalKey, type ExampleTarget } from './example-contracts';
import { ExamplePrivateResource } from './example-private-resource';
import { ExampleVaultProfile } from './example-vault-profile';
import { exampleWorkspaceProviders } from './example-workspace-providers';
import { ExampleWorkspace } from './example-workspace';
import { VaultExample } from './example/vault/vault-example';
import { VaultExampleNavigation } from './example/vault/vault-example-navigation';

import { ServerSession } from '@visomi-stack/web-angular/app/auth/session/server-session';
import { Session } from '@visomi-stack/web-angular/app/auth/session/session';
import { DatabaseHttp } from '@visomi-stack/web-angular/app/shared/db/http';
import { Navigation } from '@visomi-stack/web-angular/app/shared/navigation';

@Component({ selector: 'app-test-vault-note', template: '' })
class TestVaultNote {}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });

  return { promise, resolve };
}

it.each(['before', 'after'] as const)(
  'clears busy and autosaves when policy arrives %s note navigation ends',
  async (timing) => {
    const target = { tenantId: crypto.randomUUID(), scopeId: crypto.randomUUID(), objectId: crypto.randomUUID() };
    const ownerId = crypto.randomUUID();
    const binding: WrappingContext = {
      ownerId,
      deviceId: crypto.randomUUID(),
      origin: document.location.origin,
      method: 'pin-argon2id',
      methodId: 'A'.repeat(43),
      key: { ...exampleLocalKey(target), generation: 2 },
    };
    const profile = {
      policy: syntheticHybridPolicy,
      origin: binding.origin,
      rpId: document.location.hostname,
      objectBackups: true,
    };
    const policy = deferred<typeof profile>();
    const noteEntering = deferred<void>();
    const activateNote = deferred<boolean>();
    const finishSync = deferred<void>();
    let pauseNote = false;

    const ready = signal(false);
    const synchronized = signal(false);
    const plaintext = signal('');
    const vault = {
      ready,
      plaintext,
      release: () => ready.set(false),
      localLatestBinding: async () => binding,
      localAlternate: async () => undefined,
    };
    const unlock = vi.fn(async () => ready.set(true));
    const synchronize = vi.fn(async () => {
      await finishSync.promise;

      synchronized.set(true);
    });
    const save = vi.fn(async (_target: ExampleTarget, text: string) => plaintext.set(text));

    TestBed.configureTestingModule({
      providers: [
        ServerSession,
        { provide: Session, useExisting: ServerSession },
        {
          provide: REQUEST_CONTEXT,
          useValue: {
            auth: {
              available: true,
              session: {
                authenticated: true,
                user: { id: ownerId, email: 'vault@example.test', emailVerified: true },
                access: 'full',
                method: 'passkey',
                nextStep: null,
              },
            },
          },
        },
        provideRouter([
          {
            path: '',
            component: VaultExample,
            data: { backedSample: true },
            children: [
              {
                path: '',
                component: TestVaultNote,
                canActivate: [
                  () => {
                    if (!pauseNote) {
                      return true;
                    }

                    noteEntering.resolve();

                    return activateNote.promise;
                  },
                ],
              },
              { path: 'unlock', component: VaultUnlock, data: { vaultUnlock: true } },
            ],
          },
        ]),
      ],
    }).overrideComponent(VaultExample, {
      set: {
        providers: [
          ...exampleWorkspaceProviders,
          { provide: DatabaseHttp, useValue: { vault: () => policy.promise } },
          { provide: VaultSession, useValue: vault },
          {
            provide: ClientDatabase,
            useValue: { replica: async () => ({ hasVerifiedControl: async () => true, close: () => undefined }) },
          },
          {
            provide: ExamplePrivateResource,
            useValue: {
              vault,
              ready,
              unlock,
              synchronize,
              save,
              synchronized,
              recovery: { pin: signal('') },
              pending: () => false,
              membership: () => null,
              conflict: () => false,
              verifiedCursor: () => null,
              writerReadOnly: () => !synchronized(),
              resume: async () => undefined,
              close: () => synchronized.set(false),
            },
          },
        ],
      },
    });

    const harness = await RouterTestingHarness.create();
    const query = `?${new URLSearchParams(target)}`;
    const router = TestBed.inject(Router);
    const navigationEnd = (url: string) =>
      firstValueFrom(
        router.events.pipe(filter((event) => event instanceof NavigationEnd && event.urlAfterRedirects === url)),
      );
    const unlockPage = navigationEnd(`/unlock${query}`);

    await harness.navigateByUrl(`/${query}`, VaultExample);

    await unlockPage;

    await harness.fixture.whenStable();

    const injector = harness.routeDebugElement!.injector;
    const workspace = injector.get(ExampleWorkspace);
    const navigation = injector.get(Navigation);

    expect(router.url).toBe(`/unlock${query}`);
    expect(workspace.available()).toBe(false);

    pauseNote = true;
    workspace.pinDraft.set('012345');

    await workspace.unlockWithPin();

    expect(unlock).toHaveBeenCalledExactlyOnceWith(target, '', false, expect.objectContaining({ byteLength: 6 }), {
      mode: 'local',
      method: 'pin-argon2id',
    });

    await noteEntering.promise;

    // Let the workspace observe NavigationStart while the router is still active.
    TestBed.tick();
    expect(navigation.active()).toBe(true);
    expect(injector.get(VaultExampleNavigation).preservesTarget(navigation.context().id)).toBe(true);

    if (timing === 'before') {
      policy.resolve(profile);

      await policy.promise;

      expect(injector.get(ExampleVaultProfile).current()).toEqual(profile);
    }

    const notePage = navigationEnd(`/${query}`);

    activateNote.resolve(true);

    await notePage;

    TestBed.tick();
    expect(router.url).toBe(`/${query}`);
    expect(navigation.active()).toBe(false);

    if (timing === 'after') {
      expect(synchronize).not.toHaveBeenCalled();
      policy.resolve(profile);

      await policy.promise;

      TestBed.tick();
    }

    expect(synchronize).toHaveBeenCalledExactlyOnceWith(target, false);
    const note = 'Synthetic autosave edit';

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    try {
      finishSync.resolve();

      await vi.advanceTimersByTimeAsync(0);

      expect(workspace.editorReadOnly()).toBe(false);
      expect.soft(workspace.busy(), 'workspace busy after the opening sync').toBe(false);

      workspace.editPrivateText(note);

      await vi.advanceTimersByTimeAsync(600);

      TestBed.tick();
    } finally {
      vi.useRealTimers();
    }

    await harness.fixture.whenStable();

    expect.soft(save).toHaveBeenCalledExactlyOnceWith(target, note);
  },
);
