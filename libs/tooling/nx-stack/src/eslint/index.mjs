import maxLogicalNesting from './max-logical-nesting.mjs';
import templateSiblingNewlines from './template-sibling-newlines.mjs';

export { scriptFiles, scriptLintConfig } from './script-config.mjs';

export const workspacePlugin = {
  rules: {
    'max-logical-nesting': maxLogicalNesting,
    'template-sibling-newlines': templateSiblingNewlines,
  },
};
