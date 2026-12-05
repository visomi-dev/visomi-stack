import { isBuiltin } from 'node:module';
import { dirname, isAbsolute, matchesGlob, relative, resolve, sep } from 'node:path';

import type { parseTemplate } from 'astro-eslint-parser';
import * as ts from 'typescript';

import { sourceRoots, suites } from './map';

type ParseAstro = typeof parseTemplate;

export type Snapshot = {
  files: readonly string[];
  read: (file: string) => string | undefined;
  preload?: (files: string[]) => void;
};

type Reference = { name: string | undefined; kind: 'module' | 'lazy' | 'route' | 'resource' };
type Edge = { importer: string; route: boolean };

export type ImportGraph = {
  files: ReadonlySet<string>;
  importers: ReadonlyMap<string, Edge[]>;
  uncertainties: ReadonlyMap<string, string>;
  unreadable: string | undefined;
};

const script = /\.[cm]?[jt]sx?$/;
const unitTest = /\.(spec|test)\.[cm]?[jt]sx?$/;
// These dispatch to compiled applications at runtime behind the Nx project gate.
const compiledLoaders = [
  'apps/web/gateway/src/{api,application,realtime,site}-module.ts',
  'apps/web/realtime/src/main.ts',
  'apps/web/api/e2e/inherited-authentication.e2e.spec.ts',
];

function isPlaywrightFile(file: string): boolean {
  return suites.some(({ root, testDir }) => file.startsWith(`${root}/${testDir}/`));
}

export function isTestSpec(file: string): boolean {
  return unitTest.test(file);
}

export function isPlaywrightSpec(file: string): boolean {
  return isTestSpec(file) && isPlaywrightFile(file);
}

export function isTestOnlyCandidate(file: string): boolean {
  if (isPlaywrightFile(file)) {
    return false;
  }

  return (
    matchesGlob(file, '{apps,libs}/**/tests/**') ||
    (isTestSpec(file) && sourceRoots.some((root) => file.startsWith(root)))
  );
}

function canImport(file: string): boolean {
  return script.test(file) || file.endsWith('.astro');
}

function literal(node: ts.Node | undefined): string | undefined {
  return node && ts.isStringLiteralLike(node) ? node.text : undefined;
}

function isRouteMount(call: ts.CallExpression): boolean {
  let parent: ts.Node = call.parent;

  // A route loader can chain .then() to take a named export.
  while (ts.isPropertyAccessExpression(parent) || ts.isCallExpression(parent)) {
    parent = parent.parent;
  }

  return (
    ts.isArrowFunction(parent) &&
    ts.isPropertyAssignment(parent.parent) &&
    ['loadComponent', 'loadChildren'].includes(parent.parent.name.getText())
  );
}

function moduleReference(node: ts.Node): Reference | undefined {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
    return node.moduleSpecifier && { name: literal(node.moduleSpecifier), kind: 'module' };
  }

  if (ts.isExternalModuleReference(node)) {
    return { name: literal(node.expression), kind: 'module' };
  }

  if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
    return { name: literal(node.argument.literal), kind: 'module' };
  }

  if (ts.isCallExpression(node)) {
    const expression = node.expression;

    if (expression.kind === ts.SyntaxKind.ImportKeyword) {
      return { name: literal(node.arguments[0]), kind: isRouteMount(node) ? 'route' : 'lazy' };
    }

    if (ts.isIdentifier(expression) && expression.text === 'require') {
      return { name: literal(node.arguments[0]), kind: 'module' };
    }

    if (ts.isPropertyAccessExpression(expression) && /^import\.meta\.glob(?:Eager)?$/.test(expression.getText())) {
      return { name: undefined, kind: 'lazy' };
    }
  }

  return undefined;
}

function componentResources(node: ts.Node): Reference[] {
  if (!ts.isPropertyAssignment(node) && !ts.isShorthandPropertyAssignment(node)) {
    return [];
  }

  const key = ts.isStringLiteral(node.name) ? node.name.text : node.name.getText();

  if (!['templateUrl', 'styleUrl', 'styleUrls'].includes(key)) {
    return [];
  }

  if (ts.isShorthandPropertyAssignment(node)) {
    return [{ name: undefined, kind: 'resource' }];
  }

  if (key === 'styleUrls') {
    const urls = ts.isArrayLiteralExpression(node.initializer) ? node.initializer.elements.map(literal) : [undefined];

    return urls.map((name) => ({ name, kind: 'resource' }));
  }

  return [{ name: literal(node.initializer), kind: 'resource' }];
}

function scriptReferences(file: string, text: string): Reference[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true) as ts.SourceFile & {
    parseDiagnostics: readonly ts.Diagnostic[];
  };

  if (source.parseDiagnostics.length) {
    throw new Error('invalid TypeScript or JavaScript syntax');
  }

  const references: Reference[] = source.referencedFiles.map(({ fileName }) => ({ name: fileName, kind: 'resource' }));

  function visit(node: ts.Node): void {
    const reference = moduleReference(node);

    if (reference) {
      references.push(reference);
    }

    references.push(...componentResources(node));
    ts.forEachChild(node, visit);
  }

  visit(source);

  return references;
}

function astroReferences(parseAstro: ParseAstro, text: string): Reference[] {
  const { result, walk } = parseAstro(text);
  const references: Reference[] = [];

  // Includes imports from frontmatter, expressions, and script blocks.
  walk(result.ast, (entry) => {
    const node = entry as typeof entry & { source?: { value?: unknown } };
    const name = typeof node.source?.value === 'string' ? node.source.value : undefined;

    if (node.type === 'ImportExpression') {
      references.push({ name, kind: 'lazy' });
    } else if (
      node.source &&
      typeof node.type === 'string' &&
      /^(?:ImportDeclaration|Export(?:Named|All)Declaration)$/.test(node.type)
    ) {
      references.push({ name, kind: 'module' });
    }
  });

  return references;
}

function isInstalled(path: string): boolean {
  return path.split(sep).includes('node_modules');
}

function moduleResolver(root: string, snapshot: Snapshot, files: ReadonlySet<string>) {
  const { config, error } = ts.parseConfigFileTextToJson(
    'tsconfig.base.json',
    snapshot.read('tsconfig.base.json') ?? '',
  );

  if (error || !config?.compilerOptions) {
    throw new Error('cannot read tsconfig.base.json');
  }

  const { options, errors } = ts.convertCompilerOptionsFromJson(config.compilerOptions, root);

  if (errors.length) {
    throw new Error('cannot read compiler options from tsconfig.base.json');
  }

  const localPath = (path: string) => relative(root, path).split(sep).join('/');
  const host: ts.ModuleResolutionHost = {
    getCurrentDirectory: () => root,
    fileExists: (path) => files.has(localPath(path)) || (isInstalled(path) && ts.sys.fileExists(path)),
    readFile: (path) => (isInstalled(path) ? ts.sys.readFile(path) : snapshot.read(localPath(path))),
  };
  const cache = ts.createModuleResolutionCache(root, (path) => path, options);

  return (importer: string, name: string, kind: Reference['kind']): string | undefined => {
    const absolute = resolve(root, importer);
    const direct = localPath(resolve(dirname(absolute), name.split('?')[0]));
    const relativeModule = name.startsWith('.') || isAbsolute(name);

    if (kind === 'resource' || (relativeModule && files.has(direct))) {
      return direct;
    }

    const resolved = ts.resolveModuleName(name, absolute, options, host, cache).resolvedModule?.resolvedFileName;

    return resolved && localPath(resolved);
  };
}

export function buildImportGraph(root: string, snapshot: Snapshot, parseAstro?: ParseAstro): ImportGraph {
  const files = new Set(snapshot.files);
  const importers = new Map<string, Edge[]>();
  const uncertainties = new Map<string, string>();
  const resolveDependency = moduleResolver(root, snapshot, files);
  const sources = new Set(
    snapshot.files.filter(
      (file) =>
        matchesGlob(file, '{apps,libs}/**') &&
        canImport(file) &&
        !isTestOnlyCandidate(file) &&
        (!isTestSpec(file) || isPlaywrightSpec(file)),
    ),
  );
  let unreadable: string | undefined;

  snapshot.preload?.([...sources]);

  function link(importer: string, { name, kind }: Reference): void {
    if (!name) {
      const detail = kind === 'resource' ? 'computed resource URL' : 'computed import';

      uncertainties.set(importer, detail);

      if (compiledLoaders.every((glob) => !matchesGlob(importer, glob))) {
        unreadable ??= `${detail} in ${importer}`;
      }

      return;
    }

    if (isBuiltin(name) || name.startsWith('astro:')) {
      return;
    }

    const dependency = resolveDependency(importer, name, kind);

    if (dependency && files.has(dependency)) {
      const edges = importers.get(dependency) ?? [];

      edges.push({ importer, route: kind === 'route' });
      importers.set(dependency, edges);

      // Follow test modules only when runtime or Playwright code imports them.
      // This also discovers helpers behind a test module used at runtime.
      if (canImport(dependency)) {
        sources.add(dependency);
      }
    } else if (!dependency || !isInstalled(dependency)) {
      uncertainties.set(importer, `unresolved ${kind === 'resource' ? 'resource' : 'import'} ${name}`);
    }
  }

  for (const importer of sources) {
    try {
      const text = snapshot.read(importer);

      if (text === undefined || (importer.endsWith('.astro') && !parseAstro)) {
        throw new Error('missing importer');
      }

      const references = importer.endsWith('.astro')
        ? astroReferences(parseAstro!, text)
        : scriptReferences(importer, text);

      for (const reference of references) {
        link(importer, reference);
      }
    } catch {
      unreadable ??= `cannot parse importer ${importer}`;
    }
  }

  return { files, importers, uncertainties, unreadable };
}
