import { DOCUMENT } from '@angular/common';
import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { Hosts } from './hosts';

@Component({ template: '' })
class HostsOwner {}

const target = 'https://app.example.test/session/start';

afterEach(() => {
  TestBed.resetTestingModule();
  vi.useRealTimers();
});

it('keeps a departure for ten seconds and then allows another attempt', () => {
  vi.useFakeTimers();
  const hosts = TestBed.inject(Hosts);
  const navigate = vi.spyOn(hosts, 'navigate').mockReturnValue(true);

  hosts.navigateWithProgress(target);
  const first = hosts.departure();

  vi.advanceTimersByTime(9_999);

  expect(first).not.toBeNull();
  expect(hosts.departure()).toBe(first);
  expect(hosts.navigateWithProgress(target)).toBe(true);
  expect(navigate).toHaveBeenCalledOnce();

  vi.advanceTimersByTime(1);

  expect(hosts.departure()).toBeNull();
  expect(hosts.navigateWithProgress(target)).toBe(true);
  expect(hosts.departure()).not.toBeNull();
  expect(hosts.departure()).not.toBe(first);
  expect(navigate).toHaveBeenCalledTimes(2);
});

it('clears the timer on persisted pageshow and gives a second departure its own ten seconds', async () => {
  const hosts = TestBed.inject(Hosts);
  const view = TestBed.inject(DOCUMENT).defaultView!;

  vi.spyOn(hosts, 'navigate').mockReturnValue(true);
  const fixture = TestBed.createComponent(HostsOwner);

  await fixture.whenStable();

  vi.useFakeTimers();
  hosts.navigateWithProgress(target);

  vi.advanceTimersByTime(4_000);
  expect(vi.getTimerCount()).toBe(1);

  view.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));

  expect(hosts.departure()).toBeNull();
  expect(vi.getTimerCount()).toBe(0);

  hosts.navigateWithProgress(target);
  const second = hosts.departure();

  vi.advanceTimersByTime(6_000);

  expect(hosts.departure()).toBe(second);
  expect(second).not.toBeNull();

  vi.advanceTimersByTime(4_000);

  expect(hosts.departure()).toBeNull();
});

it('clears a departure timer on destroy even before the first render', () => {
  const hosts = TestBed.inject(Hosts);

  vi.useFakeTimers();
  vi.spyOn(hosts, 'navigate').mockReturnValue(true);
  hosts.navigateWithProgress(target);
  expect(vi.getTimerCount()).toBe(1);

  TestBed.resetTestingModule();

  expect(vi.getTimerCount()).toBe(0);
});
