import { z } from 'zod';

import { profileName, releaseVersion, ruleId } from './spec';

const text = z.string().regex(/\S/u);
const path = z.string().regex(/^(?!(?:.*\/)?\.{1,2}(?:\/|$))[^/\\:\r\n]+(?:\/[^/\\:\r\n]+)*$/u);
const decision = z.union([z.url().regex(/^https?:\/\//u), path.regex(/\.md(?:#[\w-]+)?$/u)]);

export const stackConfigSchema = z.strictObject({
  $schema: text,
  stack: releaseVersion,
  checks: z.enum(['github', 'local']).default('github'),
  profiles: z.array(profileName).min(1),
  deployables: z.array(
    z.strictObject({
      name: text,
      projects: z.array(text).min(1),
      image: path,
    }),
  ),
  exceptions: z.array(
    z.strictObject({
      rule: ruleId,
      paths: z.array(path).min(1),
      reason: text,
      decision,
    }),
  ),
});

export const baselineSchema = z.array(z.strictObject({ rule: ruleId, path }));

export type StackConfig = z.infer<typeof stackConfigSchema>;
export type Deployable = StackConfig['deployables'][number];
export type BaselineEntry = z.infer<typeof baselineSchema>[number];

export function renderStackSchema(): string {
  return `${JSON.stringify(z.toJSONSchema(stackConfigSchema, { io: 'input' }), null, 2)}\n`;
}
