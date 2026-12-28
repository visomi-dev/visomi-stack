import { expect, type Locator } from '@playwright/test';

function readFocusState(targets?: Element[]) {
  const active = document.activeElement;
  const state = {
    hasFocus: document.hasFocus(),
    visibilityState: document.visibilityState,
    activeElement: active ? { tag: active.localName, id: active.id, role: active.getAttribute('role') } : null,
  };

  if (!targets) {
    return state;
  }

  return {
    ...state,
    matches: targets.length,
    targets: targets.map((target) => ({ connected: target.isConnected, active: target === active })),
    dialogOpen: document.querySelector('dialog[open]') !== null,
  };
}

async function snapshotPageFocus(readSnapshot: () => Promise<ReturnType<typeof readFocusState>>): Promise<string> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<string>((resolve) => {
    timer = setTimeout(() => resolve('unavailable'), 5_000);
  });

  try {
    const snapshot = await Promise.race([readSnapshot().then((state) => JSON.stringify(state)), deadline]);

    return snapshot;
  } catch {
    return 'unavailable';
  } finally {
    clearTimeout(timer);
  }
}

async function describeFocusState(locator: Locator): Promise<string> {
  const page = locator.page();
  const context = page.context();
  const otherPages = (context.browser()?.contexts() ?? [context])
    .flatMap((browserContext) => browserContext.pages())
    .filter((candidate) => candidate !== page);
  const snapshots = await Promise.all([
    snapshotPageFocus(() => locator.evaluateAll(readFocusState)),
    ...otherPages.map((otherPage) => snapshotPageFocus(() => otherPage.evaluate(readFocusState, undefined))),
  ]);

  return snapshots
    .map((state, index) => {
      const label = index === 0 ? 'asserted page' : `other page ${index}`;

      return `  ${label}: ${state}`;
    })
    .join('\n');
}

export async function expectFocusedWithDiagnostics(locator: Locator): Promise<void> {
  try {
    await expect(locator).toBeFocused();
  } catch (error) {
    if (error instanceof Error) {
      const state = await describeFocusState(locator).catch(() => '  unavailable');

      // Playwright serializes the thrown error's message into the CI failure log.
      error.message += `\n\nFocus state after assertion failure:\n${state}`;
    }

    throw error;
  }
}
