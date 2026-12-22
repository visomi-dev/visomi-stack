import {
  isCallExpression,
  isIdentifier,
  isObjectLiteralExpression,
  isPropertyAssignment,
  isStringLiteralLike,
  createSourceFile,
  forEachChild,
  ScriptTarget,
  type Node,
} from 'typescript';

import type { Snapshot } from '../snapshot';
import type { Deployable } from '../spec/config';

type Stage = { base: string; user?: string; healthcheck?: string };
const healthProbe = /^(?:--[\w-]+=\S+\s+)*CMD\s+.*\/healthz(?=$|[\s"'`?])/iu;

function instructions(source: string): string[] {
  return source
    .split(/\r?\n/u)
    .filter((line) => !line.trimStart().startsWith('#'))
    .join('\n')
    .replaceAll(/\\\s*\n\s*/gu, ' ')
    .split('\n')
    .map((line) => line.trim());
}

function buildStages(source: string): Stage[] {
  const defaults = new Map<string, string>();
  const aliases = new Map<string, Stage>();
  const stages: Stage[] = [];

  for (const line of instructions(source)) {
    const arg = /^ARG\s+(\w+)=(\S+)$/iu.exec(line);
    const from = /^FROM\s+(?:--platform=\S+\s+)?(\S+)(?:\s+AS\s+(\S+))?\s*$/iu.exec(line);
    const last = stages.at(-1);

    if (arg && !last) {
      defaults.set(arg[1], arg[2]);
    }

    if (from) {
      const base = from[1].replaceAll(
        /\$\{(\w+)\}|\$(\w+)/gu,
        (token, braced: string | undefined, bare: string) => defaults.get(braced ?? bare) ?? token,
      );
      const parent = aliases.get(base.toLowerCase());
      const stage = { ...parent, base: parent?.base ?? base };

      stages.push(stage);

      if (from[2]) {
        aliases.set(from[2].toLowerCase(), stage);
      }
    }

    const user = /^USER\s+(\S+)$/iu.exec(line);
    const healthcheck = /^HEALTHCHECK\s+(.+)$/iu.exec(line);

    if (last && user) {
      last.user = user[1];
    }

    if (last && healthcheck) {
      last.healthcheck = healthcheck[1];
    }
  }

  return stages;
}

function pinned(reference: string): boolean {
  if (reference.toLowerCase() === 'scratch') {
    return true;
  }

  const image = /^(?<name>[\w./:-]+?)(?:@sha256:(?<digest>[0-9a-f]{64}))?$/u.exec(reference)?.groups;
  const nameAndTag = /^[\w.-]+(?::([\w][\w.-]*))?$/u.exec(image?.name.split('/').at(-1) ?? '');

  return Boolean(nameAndTag && nameAndTag[1] !== 'latest' && (nameAndTag[1] ?? image?.digest));
}

function nonRoot(user: string | undefined): boolean {
  return /^(?!root(?::|$)|0+(?::|$))[\w][\w.-]*(?::[\w.-]+)?$/u.test(user ?? '');
}

function property(node: Node | undefined, name: string): Node | undefined {
  if (!node || !isObjectLiteralExpression(node)) {
    return undefined;
  }

  for (const entry of node.properties) {
    if (isPropertyAssignment(entry) && entry.name.getText().replaceAll(/['"]/gu, '') === name) {
      return entry.initializer;
    }
  }

  return undefined;
}

function literal(node: Node | undefined): string | undefined {
  return node && isStringLiteralLike(node) ? node.text : undefined;
}

function railwayHealthcheck(snapshot: Snapshot, { name, image }: Deployable) {
  const source = snapshot.read('.railway/railway.ts');

  if (!source) {
    return false;
  }

  function matchService(node: Node): true | undefined {
    if (
      isCallExpression(node) &&
      isIdentifier(node.expression) &&
      node.expression.text === 'service' &&
      literal(node.arguments[0]) === name
    ) {
      const settings = node.arguments[1];

      if (
        literal(property(property(settings, 'build'), 'dockerfilePath')) === image &&
        literal(property(property(settings, 'deploy'), 'healthcheckPath')) === '/healthz'
      ) {
        return true;
      }
    }

    return forEachChild(node, matchService);
  }

  return matchService(createSourceFile('railway.ts', source, ScriptTarget.ESNext, true)) === true;
}

export function imageChecks(snapshot: Snapshot, deployables: Deployable[]) {
  const missing = [];
  const unpinned = [];
  const root = [];
  const unhealthy = [];

  for (const deployable of deployables) {
    const { name, image: path } = deployable;
    const source = snapshot.read(path);

    if (source === undefined) {
      missing.push({ path, message: `Add the image file declared by "${name}".` });
      continue;
    }

    const stages = buildStages(source);
    const final = stages.at(-1);

    if (!final || stages.some(({ base }) => !pinned(base))) {
      unpinned.push({ path, message: 'Pin every external FROM image to a non-latest tag or digest.' });
    }

    if (!nonRoot(final?.user)) {
      root.push({ path, message: 'Set a non-root USER in the final image or an ancestor stage.' });
    }

    if (!healthProbe.test(final?.healthcheck ?? '') && !railwayHealthcheck(snapshot, deployable)) {
      unhealthy.push({
        path,
        message: `Configure a /healthz health check for "${name}" in the image or its Railway service.`,
      });
    }
  }

  return {
    'images/file': missing,
    'images/base-pin': unpinned,
    'images/non-root': root,
    'images/healthcheck': unhealthy,
  };
}
