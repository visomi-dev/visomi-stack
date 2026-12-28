import type { Route } from '@playwright/test';

export function navigateFromDocument(route: Route, target: string): Promise<void> {
  // WebKit cannot fulfill intercepted requests with a redirect response.
  const destination = JSON.stringify(target).replaceAll('<', '\\u003c');

  return route.fulfill({
    status: 200,
    contentType: 'text/html',
    body: `<!doctype html><script>location.replace(${destination})</script>`,
  });
}
