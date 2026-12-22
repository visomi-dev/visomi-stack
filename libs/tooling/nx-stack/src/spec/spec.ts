import { z } from 'zod';

export const profileName = z.enum(['web', 'jobs', 'cli', 'game']);
export const releaseVersion = z.string().regex(/^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)$/u);
export const ruleId = z.string().regex(/^[a-z][a-z0-9-]+\/[a-z][a-z0-9-]+$/u);

const definitions = [
  ['layout/app-path', 'layout'],
  ['layout/kebab-case', 'layout'],
  ['layout/e2e-sibling', 'layout'],
  ['layout/project-name', 'layout'],
  ['versions/package-manager', 'versions'],
  ['versions/node', 'versions'],
  ['versions/nx', 'versions'],
  ['versions/angular', 'versions'],
  ['versions/stack', 'versions'],
  ['automation/ci-steps', 'automation'],
  ['automation/git-hooks', 'automation'],
  ['images/file', 'images'],
  ['images/base-pin', 'security'],
  ['images/non-root', 'security'],
  ['images/healthcheck', 'images'],
] as const;

const ruleIds = z.enum(definitions.map(([id]) => id));

const rule = z
  .strictObject({
    id: ruleIds,
    category: z.enum(['layout', 'versions', 'automation', 'images', 'security', 'privacy']),
    severity: z.enum(['error', 'warn']),
    autofix: z.string().min(1).optional(),
    exceptable: z.boolean(),
    docsAnchor: z.string().regex(/^#[a-z0-9-]+$/u),
  })
  .refine(({ category, exceptable }) => !(exceptable && (category === 'security' || category === 'privacy')));

const specSchema = z.strictObject({
  version: releaseVersion,
  tools: z.strictObject({
    nx: z.string().regex(/^\d+\.\d+$/u),
    angular: z.string().regex(/^\d+\.\d+$/u),
    node: z.string().min(1),
    pnpm: releaseVersion,
  }),
  profiles: z.record(profileName, z.array(ruleIds)),
  rules: z.array(rule),
});

export type RuleId = (typeof definitions)[number][0];
export type Rule = z.infer<typeof rule>;
export type Profile = z.infer<typeof profileName>;

const commonRules = definitions.map(([id]) => id).filter((id) => id !== 'versions/angular');

export const spec = specSchema.parse({
  version: '0.1.0',
  tools: { nx: '24.1', angular: '22.2', node: '24.x', pnpm: '12.15.0' },
  profiles: { web: [...commonRules, 'versions/angular'], jobs: commonRules, cli: commonRules, game: commonRules },
  rules: definitions.map(([id, category]) => ({
    id,
    category,
    severity: 'error',
    exceptable: category !== 'security',
    docsAnchor: `#${id.replace('/', '-')}`,
  })),
} satisfies z.input<typeof specSchema>);
