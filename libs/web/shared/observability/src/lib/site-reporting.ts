import { createBrowserReporter } from './browser';
import { trackVisits } from './visit-browser';
import { siteVisitPage } from './visits';

export { createBrowserReporter };

export function connectSiteActivity(
  reporter: ReturnType<typeof createBrowserReporter>,
  browser: Window,
  documentPermit: string | null,
): void {
  const permit = documentPermit && reporter.consent.permit() === documentPermit ? documentPermit : undefined;

  trackVisits(browser, reporter.consent, siteVisitPage, { ignoreCurrent: !permit });

  if (!permit) {
    return;
  }

  const path = browser.location.pathname;

  if (/^\/(?:en|es)\/blog(?:\/|$)/.test(path)) {
    void reporter.sendActivity({ kind: 'usage', event: 'blog_opened' }, permit);
  } else if (siteVisitPage(path)) {
    void reporter.sendActivity({ kind: 'usage', event: 'site_opened' }, permit);
  }
}
