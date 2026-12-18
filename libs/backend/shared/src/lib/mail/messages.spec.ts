import { describe, expect, it, vi } from 'vitest';

import { createInjector, MAIL_TRANSPORT, MAIL_ORIGIN, MAIL_QUEUE } from '../../index';

import { AuthMail, renderMessage, type CodePurpose, type SecurityNotice } from './messages';

describe('shared authentication mail', () => {
  it('does not send a broken branded message when its canonical origin is missing', async () => {
    const send = vi.fn();
    const mail = createInjector([
      AuthMail,
      { provide: MAIL_TRANSPORT, useValue: { send, close: vi.fn() } },
    ]).get<AuthMail>(AuthMail);

    await expect(mail.code('synthetic@example.test', 'recovery', '123456')).rejects.toThrow('mail_unavailable');

    await expect(mail.notice('synthetic@example.test', 'password_changed')).rejects.toThrow('mail_unavailable');

    expect(send).not.toHaveBeenCalled();
  });

  it('escapes dynamic email values and sanitizes transport failures', async () => {
    const message = renderMessage(
      'https://app.example.test',
      'verification',
      '<script>',
      '"quoted" & \'single\'',
      '123456',
    );

    expect(message.html).not.toContain('<script>');
    expect(message.html).toContain('&lt;script&gt;');
    expect(message.text).toContain('123456');
    expect(message.html).toContain('https://app.example.test/static/brand/email/v1/logotype-stack.png');
    expect(message.html).toContain('alt="Visomi Stack"');
    expect(message.html).not.toContain('{{');
    expect(message.text).not.toContain('/static/');
    const security = renderMessage('https://app.example.test', 'security', 'Security', 'A setting changed.');

    expect(security.text).toContain('recover your account');

    await expect(
      createInjector([AuthMail]).get<AuthMail>(AuthMail).code('synthetic@example.test', 'recovery', '123456'),
    ).rejects.toThrow('mail_unavailable');

    await expect(
      createInjector([AuthMail]).get<AuthMail>(AuthMail).notice('synthetic@example.test', 'password_changed'),
    ).rejects.toThrow('mail_unavailable');

    const mail = createInjector([
      AuthMail,
      { provide: MAIL_ORIGIN, useValue: 'https://app.example.test' },
      {
        provide: MAIL_TRANSPORT,
        useValue: {
          send: async () => {
            throw new Error('SYNTHETIC_SMTP_PASSWORD');
          },
          close() {
            return undefined;
          },
        },
      },
    ]).get<AuthMail>(AuthMail);

    await expect(mail.code('synthetic@example.test', 'recovery', '123456')).rejects.toThrow('mail_unavailable');

    await expect(mail.notice('synthetic@example.test', 'password_changed')).rejects.toThrow('mail_unavailable');
  });
  it('rejects configured mail without a transport or a queue', async () => {
    const mail = createInjector([
      AuthMail,
      { provide: MAIL_ORIGIN, useValue: 'https://app.example.test' },
    ]).get<AuthMail>(AuthMail);

    await expect(mail.code('synthetic@example.test', 'email_verify', '123456')).rejects.toThrow('mail_unavailable');
  });

  it('enqueues codes and notices and fails closed if enqueue fails', async () => {
    const send = vi.fn();
    const enqueue = vi.fn();
    const origin = 'https://app.example.test';
    const to = 'synthetic@example.test';
    const mail = createInjector([
      AuthMail,
      { provide: MAIL_ORIGIN, useValue: origin },
      { provide: MAIL_TRANSPORT, useValue: { send, close: vi.fn() } },
      { provide: MAIL_QUEUE, useValue: { enqueue } },
    ]).get<AuthMail>(AuthMail);
    const expiresAt = Date.now() + 60_000;

    await mail.code(to, 'email_verify', '123456', expiresAt);

    await mail.notice(to, 'password_changed');

    expect(enqueue).toHaveBeenNthCalledWith(1, {
      kind: 'code',
      origin,
      to,
      purpose: 'email_verify',
      code: '123456',
      expiresAt,
    });
    expect(enqueue).toHaveBeenNthCalledWith(2, { kind: 'notice', origin, to, notice: 'password_changed' });

    enqueue.mockRejectedValueOnce(new Error('synthetic Redis detail'));

    await expect(mail.code(to, 'email_verify', '123456')).rejects.toThrow('mail_unavailable');

    expect(send).not.toHaveBeenCalled();
  });

  it('renders and delivers each supported code and security notice through the injected transport', async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    const mail = createInjector([
      AuthMail,
      { provide: MAIL_ORIGIN, useValue: 'https://app.example.test' },
      { provide: MAIL_TRANSPORT, useValue: { send, close: vi.fn() } },
    ]).get<AuthMail>(AuthMail);
    const purposes: CodePurpose[] = [
      'email_verify',
      'email_change',
      'password_login',
      'password_reset',
      'recovery',
      'google_login',
      'google_link',
      'google_reauth',
      'enrollment',
      'reauth',
    ];
    const notices: SecurityNotice[] = [
      'email_changed',
      'password_changed',
      'google_unlinked',
      'totp_enabled',
      'totp_disabled',
      'password_reset',
      'recovery_authorized',
      'password_recovered',
      'passkey_recovered',
    ];

    expect(send).not.toHaveBeenCalled();
    for (const purpose of purposes) {
      await mail.code('synthetic@example.test', purpose, '123456');
    }
    for (const notice of notices) {
      await mail.notice('synthetic@example.test', notice);
    }
    expect(send).toHaveBeenCalledTimes(purposes.length + notices.length);
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'synthetic@example.test',
        subject: 'Verify your email',
        text: expect.stringContaining('123456'),
        html: expect.stringContaining('123456'),
      }),
    );
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        subject: 'Account security update',
        text: expect.stringContaining('Your password settings changed.'),
      }),
    );
  });
});
