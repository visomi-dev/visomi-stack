import { z } from 'zod';

export const platformSchema = z.enum(['web', 'android', 'ios', 'macos', 'windows', 'linux']);

export type SessionPlatform = z.output<typeof platformSchema>;

export function sessionPlatform(value: unknown): SessionPlatform {
  return platformSchema.safeParse(value).data ?? 'web';
}
