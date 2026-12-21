import type { ElementRef } from '@angular/core';
import { Component, DestroyRef, computed, afterNextRender, inject, signal, viewChild } from '@angular/core';
import { DOCUMENT, NgTemplateOutlet } from '@angular/common';
import { Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';

import { ExampleAvailability } from '../../db/example-availability';

import {
  Alert,
  AppShell,
  Sidebar,
  Topbar,
  NavItem,
  Navbar,
  Button,
  BusyButton,
  Link,
  ThemeSwitcher,
  Dialog,
  Avatar,
  Card,
  Disclosure,
} from '@visomi-stack/web-angular/app/ui';
import { AuthHttp } from '@visomi-stack/web-angular/app/auth/shared/http';
import { Action } from '@visomi-stack/web-angular/app/auth/shared/action';
import { AuthFeedback } from '@visomi-stack/web-angular/app/auth/shared/feedback/feedback';
import { isAdminSession, Session } from '@visomi-stack/web-angular/app/auth/session/session';
import { Logout } from '@visomi-stack/web-angular/app/auth/session/logout';
import { AuthNavigation } from '@visomi-stack/web-angular/app/auth/shared/navigation';
import { DatabaseHttp } from '@visomi-stack/web-angular/app/shared/db/http';
import { LanguageSwitcher } from '@visomi-stack/web-angular/app/i18n/language-switcher/language-switcher';
import { BrowserPrivacy } from '@visomi-stack/web-angular/app/observability/browser-privacy/browser-privacy';
import { ConsentNotice } from '@visomi-stack/web-angular/app/observability/consent-notice/consent-notice';
import { PrivacyLink } from '@visomi-stack/web-angular/app/observability/privacy-link/privacy-link';

@Component({
  selector: 'app-authenticated-layout',
  imports: [
    BrowserPrivacy,
    ConsentNotice,
    PrivacyLink,
    AppShell,
    Sidebar,
    Topbar,
    NavItem,
    Navbar,
    Button,
    BusyButton,
    Link,
    Alert,
    RouterLink,
    RouterLinkActive,
    RouterOutlet,
    ThemeSwitcher,
    Avatar,
    Card,
    Disclosure,
    NgTemplateOutlet,
    LanguageSwitcher,
    AuthFeedback,
    Dialog,
  ],
  providers: [Action, AuthHttp, Logout, DatabaseHttp, ExampleAvailability],
  templateUrl: './authenticated-layout.html',
  styleUrl: './authenticated-layout.css',
})
export class AuthenticatedLayout {
  private readonly signOut = inject(Logout);
  private readonly document = inject(DOCUMENT);
  private readonly destroyRef = inject(DestroyRef);
  private readonly router = inject(Router);
  private readonly examples = inject(ExampleAvailability);

  private readonly mobileMenu = viewChild.required(Dialog);

  private readonly desktopAccount = viewChild.required<ElementRef<HTMLElement>>('desktopAccount');

  protected readonly sidebarCompact = signal(false);
  protected readonly accountOpen = signal(false);
  protected readonly signingOutFromDesktop = signal<boolean | null>(null);

  readonly session = inject(Session);

  protected readonly accountEmail = computed(() => this.session.user()?.email ?? '');
  protected readonly accountInitials = computed(() => {
    const mailbox = this.accountEmail().split(/[+@]/, 1)[0];
    const [first = '', second] = mailbox.split(/[._-]+/).filter(Boolean);

    return (first.charAt(0) + (second?.charAt(0) ?? first.charAt(1))).toUpperCase();
  });
  protected readonly accountRouteActive = computed(() => {
    const path = this.router.lastSuccessfulNavigation()?.finalUrl?.root.children['primary']?.segments[0]?.path;

    return path === 'account' || path === 'security';
  });

  protected readonly navbarItems: readonly { path: string; label: string; icon: string; external?: boolean }[] = [
    { path: '/home', label: $localize`:@@authHome:Home`, icon: 'M3 10 12 3l9 7v11h-6v-7H9v7H3Z' },
    {
      path: '/db-example/vault',
      external: true,
      label: $localize`:@@vaultDemoTitle:Vault example`,
      icon: 'M4 5h16v14H4zM8 5v14m8-7h.01M12 12h.01',
    },
  ] as const;

  protected readonly primaryItems = computed<
    readonly { path: string; label: string; icon: string; external?: boolean }[]
  >(() => [
    this.navbarItems[0],
    ...(this.examples.enabled()
      ? [
          {
            path: '/db-example/cloud',
            label: $localize`:@@cloudExampleTitle:Cloud example`,
            icon: 'M6 18a4 4 0 0 1-.5-8 6.5 6.5 0 0 1 12.5 2.5 2.8 2.8 0 1 1 0 5.5Z',
          },
        ]
      : []),
    this.navbarItems[1],
    ...(isAdminSession(this.session)
      ? [
          {
            path: '/admin/observability',
            label: $localize`:@@observabilityTitle:Observability`,
            icon: 'M3 12h4l3-7 4 14 3-7h4',
          },
        ]
      : []),
  ]);

  protected readonly signOutLabel = $localize`:@@authSignOut:Sign out`;
  protected readonly expandSidebar = $localize`:@@shellExpandSidebar:Expand sidebar`;
  protected readonly collapseSidebar = $localize`:@@shellCollapseSidebar:Collapse sidebar`;
  protected readonly securityItems = [
    { path: '/security/passkeys', label: $localize`:@@authPasskeys:Passkeys` },
    { path: '/security/password', label: $localize`:@@authPassword:Password` },
    { path: '/security/sessions', label: $localize`:@@authSessions:Sessions` },
  ];
  protected readonly accountMenu = $localize`:@@shellAccountMenu:Account menu`;

  readonly navigation = inject(AuthNavigation);
  readonly action = inject(Action);

  async logout(desktop: boolean): Promise<void> {
    if (this.action.busy()) {
      return;
    }

    this.signingOutFromDesktop.set(desktop);

    try {
      await this.signOut.run({
        clearFlowState: () => this.navigation.clearNotification(),
        checkSessionOnFailure: true,
      });
    } finally {
      this.signingOutFromDesktop.set(null);

      if (!this.destroyRef.destroyed && this.action.error()) {
        this.closeAccount(desktop);
      }
    }
  }

  protected accountToggle(event: ToggleEvent): void {
    this.accountOpen.set(event.newState === 'open');
  }

  protected closeAccount(desktop: boolean): void {
    if (desktop) {
      this.desktopAccount().nativeElement.hidePopover?.();
    } else {
      this.mobileMenu().close();
    }
  }

  protected toggleSidebar(): void {
    this.sidebarCompact.update((compact) => !compact);
  }

  private readonly closeDesktopMenu = afterNextRender(() => {
    const media = this.document.defaultView?.matchMedia?.('(min-width: 1024px)');

    if (!media) {
      return;
    }

    const close = () => {
      if (media.matches) {
        this.mobileMenu().close();
      } else {
        this.desktopAccount().nativeElement.hidePopover?.();
      }
    };

    media.addEventListener('change', close);
    this.destroyRef.onDestroy(() => media.removeEventListener('change', close));
  });
}
