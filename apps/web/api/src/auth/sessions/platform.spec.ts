import { expect, it } from 'vitest';

import { sessionPlatform } from './platform';

it.each([
  ['android', 'android'],
  ['ios', 'ios'],
  ['macos', 'macos'],
  ['windows', 'windows'],
  ['linux', 'linux'],
  ['web', 'web'],
  ['unknown', 'web'],
  [undefined, 'web'],
])('interprets %s as %s', (value, expected) => {
  expect(sessionPlatform(value)).toBe(expected);
});
