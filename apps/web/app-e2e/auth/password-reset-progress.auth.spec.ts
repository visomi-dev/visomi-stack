import { test } from './support/fixtures';
import { describeFormProgress } from './support/form-progress';
import { initiatingButtonProgress } from './support/initiating-button-progress';
import { recoveryCodeFormProgress } from './support/recovery-code-form-progress';

describeFormProgress((locale) => {
  test(
    'forgot-password keeps progress in its initiating button',
    { tag: '@pwd-reset' },
    initiatingButtonProgress(locale, 'forgot-password', 'password/reset/request'),
  );

  test(
    'reset code form keeps progress in its submit button',
    { tag: '@pwd-reset' },
    recoveryCodeFormProgress(locale, 'reset'),
  );
});
