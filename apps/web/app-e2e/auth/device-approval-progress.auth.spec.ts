import { test } from './support/fixtures';
import { describeFormProgress } from './support/form-progress';
import { initiatingButtonProgress } from './support/initiating-button-progress';

describeFormProgress((locale) => {
  test(
    'device-approval keeps progress in its initiating button',
    { tag: '@devices' },
    initiatingButtonProgress(locale, 'device-approval', 'device-approval/request'),
  );
});
