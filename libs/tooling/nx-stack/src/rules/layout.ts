import { basename, dirname } from 'node:path/posix';

import { z } from 'zod';

import { readJson, type Snapshot } from '../snapshot';

type Project = { root: string; name: string; e2e: boolean };

const kebabCase = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const appPlatforms = 'web|jobs|cli|apple|android|windows|linux';
const appPathPattern = new RegExp(`^apps/(?:${appPlatforms})/[^/]+$`, 'u');
const projectFile = /^(?:apps|libs)\/.+\/project\.json$/u;

const projectSchema = z.object({
  name: z.string().min(1),
  tags: z.array(z.string()).optional(),
});

export function readProjects(snapshot: Snapshot): Project[] {
  return snapshot.files
    .filter((file) => projectFile.test(file))
    .map((file) => {
      const { name, tags = [] } = projectSchema.parse(readJson(snapshot, file));
      const root = dirname(file);

      return { root, name, e2e: tags.includes('type:e2e') || name.endsWith('-e2e') || root.endsWith('-e2e') };
    });
}

export function appPath(projects: Project[]) {
  return projects
    .filter(({ root }) => root.startsWith('apps/') && !appPathPattern.test(root))
    .map(({ root }) => ({
      path: root,
      message: `Place the application at apps/<${appPlatforms}>/<name>.`,
    }));
}

export function kebabDirectories(projects: Project[]) {
  return projects
    .filter(({ root }) => root.split('/').some((segment) => !kebabCase.test(segment)))
    .map(({ root }) => ({
      path: root,
      message: 'Use kebab-case for every directory segment in the project path.',
    }));
}

export function e2eSibling(projects: Project[]) {
  const applications = new Set(projects.filter(({ e2e }) => !e2e).map(({ root }) => root));

  return projects
    .filter(({ root, e2e }) => e2e && !(root.endsWith('-e2e') && applications.has(root.slice(0, -4))))
    .map(({ root }) => ({
      path: root,
      message: 'Place the E2E project next to its application using the <app>-e2e directory name.',
    }));
}

export function projectName(projects: Project[]) {
  return projects
    .filter(({ root }) => appPathPattern.test(root))
    .flatMap(({ root, name }) => {
      const expected = `${basename(dirname(root))}-${basename(root)}`;

      return name === expected ? [] : [{ path: root, message: `Name the Nx project "${expected}".` }];
    });
}
