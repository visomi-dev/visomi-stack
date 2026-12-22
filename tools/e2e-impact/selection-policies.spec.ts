import { describe, expect, test } from 'vitest';

import { buildImportGraph, type Snapshot } from './import-graph';
import { planSelection } from './impact';

const helper = 'libs/development/testing/src/lib/authenticator.ts';
const inheritedApi = 'apps/web/api/e2e/inherited-authentication.e2e.spec.ts';
const config = JSON.stringify({
  compilerOptions: {
    module: 'esnext',
    moduleResolution: 'bundler',
    paths: { '@fixture/testing': [`./${helper}`] },
  },
});

function select(file: string, sources: Record<string, string>) {
  const contents: Record<string, string> = { 'tsconfig.base.json': config, ...sources };
  const snapshot: Snapshot = { files: Object.keys(contents), read: (path) => contents[path] };

  return planSelection([file], false, {
    before: snapshot,
    after: snapshot,
    graphs: () => [buildImportGraph(process.cwd(), snapshot)],
  });
}

describe('selection rules for startup specs and tooling', () => {
  test.each([
    'apps/web/realtime/src/app.spec.ts',
    'apps/web/realtime/src/devices/approval.spec.ts',
    'apps/web/app/src/main.spec.ts',
    'apps/web/playwright.config.spec.ts',
  ])('omits a colocated unit spec without runtime importers at %s', (file) => {
    const plan = select(file, { [file]: 'export {};' });

    expect(plan.full).toBe(false);
    expect(plan.reasons.join(' ')).toContain('no production or Playwright importers');
  });

  test('checks the actual importer of a startup-named unit spec', () => {
    const unit = 'apps/web/realtime/src/app.spec.ts';
    const smoke = 'apps/web/api/e2e/app-boundary.spec.ts';
    const plan = select(unit, {
      [unit]: 'export const example = 1;',
      [smoke]: 'import { example } from "../../realtime/src/app.spec";',
    });

    expect(plan.full).toBe(false);
    expect(plan.reasons).toEqual([`spec ${smoke} via import graph ${unit} -> ${smoke}`]);
  });

  test.each([
    'apps/web/app/eslint.config.mjs',
    'libs/backend/db/eslint.config.mjs',
    'eslint.config.mjs',
    'tools/deployment/reset-all-data.mjs',
    'tools/deployment/reset-all-data.spec.mjs',
    'tools/deployment/reset-all-data.integration.mjs',
  ])('omits tooling files at %s', (file) => {
    const plan = planSelection([file]);

    expect(plan.full).toBe(false);
    expect(plan.reasons.join(' ')).toContain('no E2E:');
    expect(plan.tags.size + plan.specs.size + plan.projects.size).toBe(0);
  });
});

describe('compiled API import in the inherited authentication spec', () => {
  test('reaches the spec through its helpers while leaving the compiled build to Nx', () => {
    const plan = select(helper, {
      [helper]: 'export function authenticator() {}',
      [inheritedApi]: `import { authenticator } from '@fixture/testing';
        require(resolve(__dirname, '../../../../dist/apps/web/api/app'));`,
    });

    expect(plan.full).toBe(false);
    expect(plan.reasons).toEqual([`spec ${inheritedApi} via import graph ${helper} -> ${inheritedApi}`]);
  });

  test.each(['__dirname, implementation', "__dirname, '../../../../dist/apps/web/api/app', implementation"])(
    'fails closed for a different computed require in the same spec (%s)',
    (argumentsText) => {
      const plan = select(helper, {
        [helper]: 'export function authenticator() {}',
        [inheritedApi]: `import { authenticator } from '@fixture/testing'; require(resolve(${argumentsText}));`,
      });

      expect(plan.full).toBe(true);
      expect(plan.reasons.join(' ')).toContain(`computed import in ${inheritedApi}`);
    },
  );
});
