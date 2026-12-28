import { test } from './support/fixtures';
import { describeFormProgress } from './support/form-progress';
import { initiatingButtonProgress } from './support/initiating-button-progress';
import { recoveryCodeFormProgress } from './support/recovery-code-form-progress';

describeFormProgress((locale) => {
  test(
    'recovery keeps progress in its initiating button',
    { tag: '@recovery-codes' },
    initiatingButtonProgress(locale, 'recovery', 'recovery/request'),
  );

  test(
    'recovery code form keeps progress in its submit button',
    { tag: '@recovery-codes' },
    recoveryCodeFormProgress(locale, 'recovery'),
  );
});
