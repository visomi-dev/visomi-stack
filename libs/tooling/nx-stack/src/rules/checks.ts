import type { Snapshot } from '../snapshot';
import type { StackConfig } from '../spec/config';
import type { RuleId } from '../spec/spec';

import { ciSteps, gitHooks } from './automation';
import { imageChecks } from './images';
import { appPath, e2eSibling, kebabDirectories, projectName, readProjects } from './layout';
import { angularVersion, nodeVersion, nxVersion, packageManager, readManifest, stackVersion } from './versions';

type Location = { path: string; message: string };

export function runRules(snapshot: Snapshot, config: StackConfig): Record<RuleId, Location[]> {
  const projects = readProjects(snapshot);
  const manifest = readManifest(snapshot);

  return {
    'layout/app-path': appPath(projects),
    'layout/kebab-case': kebabDirectories(projects),
    'layout/e2e-sibling': e2eSibling(projects),
    'layout/project-name': projectName(projects),
    'versions/package-manager': packageManager(manifest),
    'versions/node': nodeVersion(manifest),
    'versions/nx': nxVersion(manifest),
    'versions/angular': angularVersion(manifest),
    'versions/stack': stackVersion(config),
    'automation/ci-steps': ciSteps(snapshot, config.checks),
    'automation/git-hooks': gitHooks(snapshot, config.checks),
    ...imageChecks(snapshot, config.deployables),
  };
}
