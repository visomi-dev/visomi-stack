import { type Durations, median } from './durations';
import type { CiSelection } from './execution';
import type { Inventory, Selection } from './impact';

// CI timings show that WebKit needs an extra group to keep pace with the other browsers.
const authGroupLimits: { default: number; [browser: string]: number | undefined } = {
  default: 2,
  'auth-webkit': 3,
};

export function authCiGroups(job: Selection, inventory: Inventory, durations: Durations): CiSelection[] {
  if (job.specs === 'none') {
    return [];
  }

  const counts = new Map<string, number>();

  for (const { file, browsers } of inventory.specs) {
    if (browsers.includes(job.browser)) {
      counts.set(file, (counts.get(file) ?? 0) + 1);
    }
  }

  const selected = job.specs === 'all' ? [...counts.keys()] : [...new Set(job.specs)];
  const known = durations[job.browser] ?? {};
  const fallback = median(Object.values(known));
  // With the same three workers per group, summed test time approximates worker load across files.
  const files = selected
    .sort()
    .map((file) => ({ file, weight: known[file] ?? fallback ?? counts.get(file)! }))
    .sort((a, b) => b.weight - a.weight);
  const limit = authGroupLimits[job.browser] ?? authGroupLimits.default;
  const groups = Array.from({ length: Math.min(limit, files.length) }, () => ({
    weight: 0,
    specs: [] as string[],
  }));

  for (const [index, { file, weight }] of files.entries()) {
    const lightest = groups[index] ?? groups.reduce((best, group) => (group.weight < best.weight ? group : best));

    lightest.specs.push(file);
    lightest.weight += weight;
  }

  return groups.map(({ specs }, index) => ({ ...job, specs: specs.sort(), group: `${index + 1}/${groups.length}` }));
}

export function authMatrix(jobs: Selection[], inventory: Inventory, durations: Durations): CiSelection[] {
  const groups = jobs
    .filter(({ browser }) => browser && !browser.startsWith('single-'))
    .flatMap((job) => authCiGroups(job, inventory, durations));

  for (const single of jobs.filter(({ browser }) => browser.startsWith('single-'))) {
    // Use the existing browser container and start the separate single-origin fixture afterward.
    const splitBrowser = single.browser.replace(/^single-/, 'auth-');
    const group = groups.findLast(({ browser }) => browser === splitBrowser);

    if (group) {
      group.single = single;
    } else {
      groups.push({ ...single, group: '1/1' });
    }
  }

  return groups;
}
