export const enabled = Boolean(process.env.VISOMI_E2E_COVERAGE);
export const preload = './tools/e2e-impact/pilot/preload.mts';

/** @type {Pick<import('@playwright/test').PlaywrightTestConfig, 'workers' | 'reporter'>} */
export const runner = enabled ? { workers: 1, reporter: [['list'], [`${import.meta.dirname}/reporter.ts`]] } : {};

/** @param {string} role @param {string} entry */
export function serverCommand(role, entry) {
  return enabled
    ? `env VISOMI_E2E_COVERAGE_ROLE=${role} node --import tsx --import ${preload} ${entry}`
    : `node ${entry}`;
}
