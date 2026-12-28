import { authPage, expect } from './fixtures';

export function expectSignInRedirect(status: number, location: string | undefined, protectedUrl: string) {
  const target = new URL(protectedUrl);
  const redirect = new URL(location ?? '', target);

  expect(status).toBe(303);
  expect(redirect.origin + redirect.pathname).toBe(authPage('/api/auth/handoff/issue'));
  expect(redirect.searchParams.get('target')).toBe(target.pathname + target.search);
  expect(redirect.searchParams.get('challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
}
