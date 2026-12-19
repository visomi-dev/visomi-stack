import { z } from 'zod';

import { inject, InjectionToken } from '../injection';

import { MAIL_TRANSPORT, type MailTransport } from './smtp';
import { templates } from './templates.generated';

export const MAIL_ORIGIN = new InjectionToken<string>('canonical mail asset origin');

const copy = {
  email_verify: ['Verify your email', 'Enter this code to finish setting up your account.'],
  email_change: ['Confirm your new email', 'Enter this code to change your email address.'],
  password_login: ['Confirm your sign-in', 'Enter this code to finish signing in.'],
  password_reset: ['Reset your password', 'Enter this code to reset your password.'],
  recovery: ['Recover your account', 'Enter this code to start account recovery.'],
  google_login: ['Verify your email', 'Enter this code to confirm your email for Google sign-in.'],
  google_link: ['Verify your email', 'Enter this code to link Google to your account.'],
  google_reauth: ['Confirm your email', 'Enter this code to confirm your Google identity.'],
  enrollment: ['Confirm your new password', 'Enter this code to finish setting up your new sign-in method.'],
  reauth: ['Confirm your identity', 'Enter this code to confirm your identity.'],
} as const;

const notices = {
  email_changed: 'Your account email address changed.',
  password_changed: 'Your password settings changed.',
  google_unlinked: 'Google was disconnected from your account.',
  totp_enabled: 'An authenticator app was enabled for your account.',
  totp_disabled: 'Your authenticator app was removed.',
  password_reset: 'Your password was reset.',
  recovery_authorized: 'Account recovery was authorized.',
  password_recovered: 'Account recovery completed with a new password.',
  passkey_recovered: 'Account recovery completed with a new passkey.',
} as const;

export type SecurityNotice = keyof typeof notices;

export type CodePurpose = keyof typeof copy;
const addressFields = {
  to: z
    .string()
    .max(254)
    .regex(/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/)
    .refine((value) =>
      [...value].every((character) => character.charCodeAt(0) >= 32 && character.charCodeAt(0) !== 127),
    ),
  origin: z.url({ protocol: /^https?$/ }).refine((value) => URL.parse(value)?.origin === value),
};

export const mailPayload = z.discriminatedUnion('kind', [
  z.strictObject({
    ...addressFields,
    kind: z.literal('code'),
    purpose: z.enum(Object.keys(copy) as CodePurpose[]),
    code: z.string().regex(/^\d{6}$/),
    expiresAt: z.int().positive(),
  }),
  z.strictObject({
    ...addressFields,
    kind: z.literal('notice'),
    notice: z.enum(Object.keys(notices) as SecurityNotice[]),
  }),
]);

export type MailPayload = z.infer<typeof mailPayload>;
export type MailQueue = { enqueue: (payload: MailPayload) => Promise<void> };
export const MAIL_QUEUE = new InjectionToken<MailQueue>('mail queue');

const escape = (value: string) =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

export function renderMessage(
  origin: string,
  kind: 'verification' | 'security',
  title: string,
  description: string,
  code = '',
) {
  const fields = { title, description, code, origin: new URL(origin).origin };
  const html = templates[kind].replaceAll(
    /\{\{\s*(title|description|code|origin)\s*\}\}/g,
    (_match, field: keyof typeof fields) => escape(fields[field]),
  );

  return {
    subject: title,
    html,
    text: `${title}\n\n${description}\n\n${code ? `${code}\n\nThis code expires in 10 minutes. If you did not request it, ignore this email.` : 'If you did not make this change, recover your account from the sign-in page.'}`,
  };
}

export async function deliverMail(transport: MailTransport, payload: MailPayload) {
  const { to, origin } = payload;

  if (payload.kind === 'code') {
    const [title, description] = copy[payload.purpose];

    await transport.send({ to, ...renderMessage(origin, 'verification', title, description, payload.code) });
  } else {
    await transport.send({
      to,
      ...renderMessage(origin, 'security', 'Account security update', notices[payload.notice]),
    });
  }
}

export class AuthMail {
  private readonly transport = inject<MailTransport>(MAIL_TRANSPORT, { optional: true });
  private readonly queue = inject(MAIL_QUEUE, { optional: true });
  private readonly origin = inject(MAIL_ORIGIN, { optional: true });

  async code(to: string, purpose: CodePurpose, code: string, expiresAt = Date.now() + 10 * 60_000) {
    await this.send({ kind: 'code', to, purpose, code, expiresAt });
  }

  async notice(to: string, notice: SecurityNotice) {
    await this.send({ kind: 'notice', to, notice });
  }

  private async send(
    message:
      Omit<Extract<MailPayload, { kind: 'code' }>, 'origin'> | Omit<Extract<MailPayload, { kind: 'notice' }>, 'origin'>,
  ) {
    try {
      if (!this.origin) {
        throw new Error('mail_origin_missing');
      }

      const payload = { ...message, origin: new URL(this.origin).origin };

      if (this.queue) {
        await this.queue.enqueue(payload);
      } else if (this.transport) {
        await deliverMail(this.transport, payload);
      } else {
        throw new Error('mail_transport_missing');
      }
    } catch {
      throw new Error('mail_unavailable');
    }
  }
}
