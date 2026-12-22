import { ApplicationRef, EnvironmentInjector, PLATFORM_ID, createEnvironmentInjector } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { type Event, NavigationCancel, NavigationCancellationCode, NavigationEnd, Router } from '@angular/router';
import { Subject } from 'rxjs';

import { provideInitialNavigationRender } from './initial-navigation-render';

function setup(platform = 'browser') {
  const events = new Subject<Event>();
  const tick = vi.fn();
  const injector = createEnvironmentInjector(
    [
      { provide: ApplicationRef, useValue: { tick } },
      { provide: Router, useValue: { events } },
      { provide: PLATFORM_ID, useValue: platform },
      provideInitialNavigationRender(),
    ],
    TestBed.inject(EnvironmentInjector),
  );

  return { events, tick, injector };
}

it('renders synchronously on the first successful navigation, including after a redirect', () => {
  const { events, tick, injector } = setup();

  try {
    events.next(new NavigationCancel(1, '/', '', NavigationCancellationCode.Redirect));
    expect(tick).not.toHaveBeenCalled();

    events.next(new NavigationEnd(2, '/home', '/home'));
    expect(tick).toHaveBeenCalledOnce();

    events.next(new NavigationEnd(3, '/account', '/account'));
    expect(tick).toHaveBeenCalledOnce();
  } finally {
    injector.destroy();
  }
});

it('stops listening when the application injector is destroyed', () => {
  const { events, tick, injector } = setup();

  injector.destroy();
  events.next(new NavigationEnd(1, '/home', '/home'));

  expect(tick).not.toHaveBeenCalled();
});

it('does not render on the server', () => {
  const { events, tick, injector } = setup('server');

  try {
    events.next(new NavigationEnd(1, '/home', '/home'));
    expect(tick).not.toHaveBeenCalled();
  } finally {
    injector.destroy();
  }
});
