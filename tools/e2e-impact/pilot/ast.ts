import { dirname, posix } from 'node:path';

import * as ts from 'typescript';

import { identity, type FunctionRecord, type Span } from './model';

export type SourceFunction = FunctionRecord & { body: Span; unsafe: boolean };
type Functions = {
  parsed: boolean;
  named: SourceFunction[];
  components: { template: string; owner: FunctionRecord }[];
};

const allowedName = /^[\p{ID_Start}_$][\p{ID_Continue}$]*$/u;
const unsafeCalls =
  /^(?:inject|provide[A-Z]\w*|importProvidersFrom|makeEnvironmentProviders|(?:\.use|\.get|\.post|\.put|\.patch|\.delete|\.route|\.register))$/;

function staticName(node: ts.Node | undefined): string | undefined {
  if (node && (ts.isIdentifier(node) || ts.isPrivateIdentifier(node) || ts.isStringLiteral(node))) {
    return allowedName.test(node.text.replace(/^#/, '')) ? node.text : undefined;
  }

  return undefined;
}

function functionName(node: ts.SignatureDeclaration): string | undefined {
  if (ts.isConstructorDeclaration(node)) {
    return 'constructor';
  }

  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
    const parent = node.parent;

    if (ts.isVariableDeclaration(parent) || ts.isPropertyDeclaration(parent) || ts.isPropertyAssignment(parent)) {
      return staticName(parent.name);
    }

    // A function expression passed as a callback has no stable occurrence identity.
    return undefined;
  }

  return staticName(node.name);
}

function functionKind(node: ts.SignatureDeclaration): string {
  if (ts.isConstructorDeclaration(node)) {
    return 'constructor';
  }

  if (ts.isGetAccessorDeclaration(node)) {
    return 'get';
  }

  if (ts.isSetAccessorDeclaration(node)) {
    return 'set';
  }

  if (ts.isMethodDeclaration(node)) {
    return ts.getModifiers(node)?.some(({ kind }) => kind === ts.SyntaxKind.StaticKeyword) ? 'static-method' : 'method';
  }

  return ts.isArrowFunction(node) ? 'arrow' : 'function';
}

function hasSetup(node: ts.Node): boolean {
  if (ts.isCallExpression(node)) {
    const callee = node.expression;

    if (ts.isIdentifier(callee) && unsafeCalls.test(callee.text)) {
      return true;
    }

    if (ts.isPropertyAccessExpression(callee)) {
      const receiver = callee.expression.getText();

      if (/(?:^|\.)(?:app|router|routes|server)$/i.test(receiver) && unsafeCalls.test(`.${callee.name.text}`)) {
        return true;
      }
    }
  }

  return ts.forEachChild(node, hasSetup) ?? false;
}

function componentTemplates(node: ts.ClassDeclaration): string[] {
  const paths: string[] = [];

  for (const { expression } of ts.getDecorators(node) ?? []) {
    if (!ts.isCallExpression(expression) || expression.expression.getText() !== 'Component') {
      continue;
    }

    const options = expression.arguments[0];

    if (!options || !ts.isObjectLiteralExpression(options)) {
      continue;
    }

    for (const property of options.properties) {
      if (!ts.isPropertyAssignment(property) || staticName(property.name) !== 'templateUrl') {
        continue;
      }

      const value = property.initializer;

      if (ts.isStringLiteral(value) && /^\.\/(?:[\w.-]+\/)*[\w.-]+\.html$/.test(value.text)) {
        paths.push(value.text);
      }
    }
  }

  return paths;
}

function containerName(node: ts.Node): string | undefined {
  if (ts.isClassLike(node) || ts.isModuleDeclaration(node)) {
    return staticName(node.name);
  }

  const parent = node.parent;

  return ts.isVariableDeclaration(parent) || ts.isPropertyAssignment(parent) || ts.isPropertyDeclaration(parent)
    ? staticName(parent.name)
    : undefined;
}

export function inspect(file: string, text: string): Functions {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const named: SourceFunction[] = [];
  const components: Functions['components'] = [];

  function visit(node: ts.Node, names: string[]): void {
    if (ts.isClassLike(node) || ts.isModuleDeclaration(node) || ts.isObjectLiteralExpression(node)) {
      const scope = containerName(node);

      if (!scope) {
        return;
      }

      names = [...names, scope];

      if (ts.isClassDeclaration(node)) {
        for (const template of componentTemplates(node)) {
          components.push({
            template: posix.normalize(posix.join(dirname(file), template)),
            owner: { file, name: names.join('.'), kind: 'component', span: [node.getStart(source), node.end] },
          });
        }
      }
    } else if (ts.isFunctionLike(node)) {
      const scope = functionName(node);

      if (!scope) {
        return;
      }

      names = [...names, scope];
      const body = 'body' in node ? node.body : undefined;

      if (body) {
        named.push({
          file,
          name: names.join('.'),
          kind: functionKind(node),
          span: [node.getStart(source), node.end],
          body: [body.getStart(source), body.end],
          unsafe: ts.isConstructorDeclaration(node) || hasSetup(body),
        });
      }
    }

    ts.forEachChild(node, (child) => visit(child, names));
  }

  visit(source, []);
  const parsed = !(source as ts.SourceFile & { parseDiagnostics: readonly ts.Diagnostic[] }).parseDiagnostics.length;

  return { parsed, named, components };
}

export function uniqueFunctions(functions: SourceFunction[]): Map<string, SourceFunction> {
  const counts = new Map<string, number>();

  for (const fn of functions) {
    const id = identity(fn);

    counts.set(id, (counts.get(id) ?? 0) + 1);
  }

  return new Map(functions.filter((fn) => counts.get(identity(fn)) === 1).map((fn) => [identity(fn), fn]));
}
