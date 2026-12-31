import { parseTemplate } from 'astro-eslint-parser';
import { describe, expect, test } from 'vitest';

import { buildImportGraph, type Snapshot } from './import-graph';
import { planSelection, type Suite } from './impact';

const helper = 'libs/development/testing/src/lib/authenticator.ts';
const inheritedApi = 'apps/web/api/e2e/inherited-authentication.e2e.spec.ts';
const config = JSON.stringify({
  compilerOptions: {
    module: 'esnext',
    moduleResolution: 'bundler',
    paths: { '@fixture/testing': [`./${helper}`] },
  },
});

function snapshot(sources: Record<string, string>): Snapshot {
  const contents: Record<string, string> = { 'tsconfig.base.json': config, ...sources };

  return { files: Object.keys(contents), read: (path) => contents[path] };
}

function select(file: string, sources: Record<string, string>, head?: Record<string, string>) {
  const before = snapshot(sources);
  const after = head ? snapshot(head) : before;

  return planSelection([file], false, {
    before,
    after,
    graphs: () =>
      [...new Set([before, after])].map((version) => buildImportGraph(process.cwd(), version, parseTemplate)),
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
    '.github/workflows/android-signed-apk.yml',
    'tools/deployment/container.sh',
    'tools/deployment/smoke.mjs',
    'tools/deployment/jaeger-check.mjs',
    'tools/deployment/telemetry-report.mjs',
    'tools/deployment/reset-all-data.mjs',
    'tools/deployment/reset-all-data.spec.mjs',
    'tools/deployment/reset-all-data.integration.mjs',
  ])('omits tooling files at %s', (file) => {
    const plan = planSelection([file]);

    expect(plan.full).toBe(false);
    expect(plan.reasons.join(' ')).toContain('no E2E:');
    expect(plan.tags.size + plan.specs.size + plan.projects.size).toBe(0);
  });

  test('keeps unclassified deployment scripts conservative', () => {
    expect(planSelection(['tools/deployment/new-tool.mjs']).full).toBe(true);
  });
});

describe('Nx project config changes', () => {
  test.each<[string, Suite['project'][]]>([
    ['apps/web/app-e2e/project.json', ['web-app-e2e']],
    ['apps/web/gateway/project.json', ['web-gateway']],
    ['libs/web/frontend/ui/project.json', ['web-app-e2e', 'web-gateway', 'web-site']],
    ['libs/tooling/nx-stack/project.json', []],
  ])('uses the config-specific Nx affected list for %s', (file, projects) => {
    const current = snapshot({ [file]: '{}' });
    const plan = planSelection([file, inheritedApi], false, {
      before: current,
      after: current,
      graphs: () => [],
      affectedProjects: (files) => {
        expect(files).toEqual([file]);

        return projects;
      },
    });

    expect(plan.full).toBe(false);
    expect([...plan.projects]).toEqual(projects);
    expect([...plan.specs]).toEqual([inheritedApi]);
  });

  test('runs all suites when Nx cannot supply a project list', () => {
    const file = 'apps/web/gateway/project.json';
    const current = snapshot({ [file]: '{}' });
    const plan = planSelection([file], false, {
      before: current,
      after: current,
      graphs: () => [],
      affectedProjects: () => {
        throw new Error('Nx failed');
      },
    });

    expect(plan).toMatchObject({ full: true, allProjects: true });
  });

  test('runs all suites when a project config is deleted', () => {
    const file = 'apps/web/gateway/project.json';
    const plan = planSelection([file], false, {
      before: snapshot({ [file]: '{}' }),
      after: snapshot({}),
      graphs: () => [],
      affectedProjects: () => [],
    });

    expect(plan).toMatchObject({ full: true, allProjects: true });
  });

  test.each(['.github/workflows/ci.yml', 'pnpm-lock.yaml', 'project.json', 'nx.json', 'tsconfig.base.json'])(
    'selects the full workspace for %s',
    (file) => {
      expect(planSelection([file])).toMatchObject({ full: true, allProjects: true });
    },
  );

  test('selects the full workspace in manual mode with an empty diff', () => {
    expect(planSelection([], true)).toMatchObject({ full: true, allProjects: true });
  });
});

describe('import targets', () => {
  const feature = 'apps/web/app/src/app/db/example-pairing-code.ts';
  const pairingFixture = 'apps/web/app-e2e/auth/support/pairing.ts';
  const pairing = 'apps/web/app-e2e/auth/vault-pairing.auth.spec.ts';

  test.each(['', '.href'])('follows literal file URL imports with suffix %j', (suffix) => {
    const plan = select(pairingFixture, {
      [pairingFixture]: 'export {};',
      [pairing]: `void import(new URL("support/pairing.ts?fixture#exports", import.meta.url)${suffix});`,
    });

    expect(plan.full).toBe(false);
    expect([...plan.specs]).toEqual([pairing]);
  });

  test('follows a literal file URL in Astro frontmatter', () => {
    const field = 'libs/web/frontend/ui/src/lib/field.ts';
    const plan = select(field, {
      [field]: 'export {};',
      'apps/web/site/src/components/field.astro':
        '---\nawait import(new URL("../../../../../libs/web/frontend/ui/src/lib/field.ts", import.meta.url).href);\n---\n<div />',
    });

    expect(plan.full).toBe(false);
    expect([...plan.tags]).toContain('@site-pages');
  });

  test.each(['import(variable);', 'import(new URL(variable, import.meta.url).href);', 'require(variable);'])(
    'runs all suites when %s could load a directly mapped feature',
    (expression) => {
      const plan = select(feature, { [feature]: 'export {};', [pairing]: expression });

      expect(plan).toMatchObject({
        full: true,
        allProjects: true,
        reasons: [`runAll: computed import in ${pairing}`],
      });
    },
  );

  test('runs all suites when a computed import has been removed from the head', () => {
    const head = { [feature]: 'export {};', [pairing]: 'export {};' };
    const plan = select(feature, { ...head, [pairing]: 'void import(variable);' }, head);

    expect(plan).toMatchObject({ full: true, allProjects: true });
  });

  test('allows the compiled loaders and detects an unrelated computed import beside them', () => {
    const gateway = 'apps/web/gateway/src/api-module.ts';
    const sources = {
      [feature]: 'export {};',
      [gateway]: 'void import(entry.href);',
      'apps/web/realtime/src/main.ts': 'void import(new URL("../api/app.js", import.meta.url).href);',
    };

    expect(select(feature, sources).full).toBe(false);
    expect(select(feature, { ...sources, [gateway]: `${sources[gateway]} void import(otherEntry);` })).toMatchObject({
      full: true,
      allProjects: true,
      reasons: [`runAll: computed import in ${gateway}`],
    });
  });

  test('runs all suites if the graph cannot parse an importer', () => {
    const plan = select(feature, { [feature]: 'export {};', [pairing]: 'import(' });

    expect(plan).toMatchObject({
      full: true,
      allProjects: true,
      reasons: [`runAll: cannot parse importer ${pairing}`],
    });
  });

  test('selects suites that import shared loopback origins from their Playwright config', () => {
    const loopback = 'libs/development/testing/src/loopback-origins.cjs';
    const preload = 'import "../../../libs/development/testing/src/loopback-origins.cjs";';
    const plan = select(loopback, {
      [loopback]: 'module.exports = {};',
      'apps/web/app-e2e/playwright.config.mts': preload,
      'apps/web/site/playwright.config.mts': preload,
      'apps/web/api/playwright.config.mts': 'export {};',
    });

    expect(plan.full).toBe(false);
    expect([...plan.projects].sort()).toEqual(['web-app-e2e', 'web-site']);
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
