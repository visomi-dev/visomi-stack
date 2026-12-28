import { expect, test } from 'vitest';

import { authCiGroups, authMatrix } from './auth-groups';
import type { Inventory, Selection, Spec } from './impact';
import { suites } from './map';

const browser = 'auth-chromium';
const firefox = 'auth-firefox';
const webkit = 'auth-webkit';
const suite = suites.find(({ auth }) => auth)!;
const a = 'a.auth.spec.ts';
const b = 'b.auth.spec.ts';
const c = 'c.auth.spec.ts';
const d = 'd.auth.spec.ts';

function spec(file: string, browsers = [browser, firefox, webkit]): Spec {
  return { file, line: 1, tags: [], browsers };
}

function inventory(specs: Spec[]): Inventory {
  return { suite, specs, browsers: [browser, firefox, webkit] };
}

const full = { project: suite.project, browser, specs: 'all' } satisfies Selection;

test.each([
  {
    browser,
    groups: [
      [a, c],
      [b, d],
    ],
  },
  {
    browser: firefox,
    groups: [
      [a, c],
      [b, d],
    ],
  },
  { browser: webkit, groups: [[a, d], [b], [c]] },
])('balances $browser within its group limit and breaks ties by path', ({ browser: projectBrowser, groups }) => {
  const selection = { ...full, browser: projectBrowser };
  const specs = [spec(d), spec(b), spec(c), spec(a)];
  const first = authCiGroups(selection, inventory(specs), {});
  const second = authCiGroups(selection, inventory(specs.toReversed()), {});

  expect(first).toEqual(
    groups.map((files, index) => ({ ...selection, group: `${index + 1}/${groups.length}`, specs: files })),
  );
  expect(second).toEqual(first);
});

test('uses the browser median for unknown files, including timings outside the selection', () => {
  const unselected = 'unselected.auth.spec.ts';
  const durations = { [browser]: { [a]: 100, [unselected]: 20 }, [firefox]: { [b]: 1000 } };
  const selection = { ...full, specs: [d, c, a, b, b] };

  expect(authCiGroups(selection, inventory([spec(a), spec(b), spec(c), spec(d), spec(unselected)]), durations)).toEqual(
    [
      { ...selection, group: '1/2', specs: [a, d] },
      { ...selection, group: '2/2', specs: [b, c] },
    ],
  );
});

test('falls back to per-browser test counts and keeps a dominating file in one group', () => {
  const specs = [...Array.from({ length: 4 }, () => spec(d)), spec(a), spec(b), spec(c, [firefox])];

  expect(authCiGroups(full, inventory(specs), { [firefox]: { [a]: 1000 } })).toEqual([
    { ...full, group: '1/2', specs: [d] },
    { ...full, group: '2/2', specs: [a, b] },
  ]);
});

test('omits empty groups for a single file or an empty selection', () => {
  const onlyChromium = inventory([spec(a, [browser])]);

  expect(authCiGroups(full, onlyChromium, {})).toEqual([{ ...full, group: '1/1', specs: [a] }]);
  expect(authCiGroups({ ...full, browser: firefox }, onlyChromium, {})).toEqual([]);
  expect(authCiGroups({ ...full, specs: 'none' }, onlyChromium, {})).toEqual([]);
  expect(authCiGroups({ ...full, specs: [] }, onlyChromium, {})).toEqual([]);
});

test('runs single mode on the last existing group for each engine, or by itself when selected alone', () => {
  const single = { ...full, browser: 'single-chromium', specs: [c, d] };
  const singleFirefox = { ...full, browser: 'single-firefox', specs: [c] };
  const all = inventory([
    spec(a),
    spec(b),
    spec(c, [single.browser, singleFirefox.browser]),
    spec(d, [single.browser]),
  ]);

  expect(authMatrix([full, single, singleFirefox], all, {})).toEqual([
    { ...full, specs: [a], group: '1/2' },
    { ...full, specs: [b], group: '2/2', single },
    { ...singleFirefox, group: '1/1' },
  ]);
});
