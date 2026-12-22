import assert from 'node:assert/strict';
import { resolve } from 'node:path';

import { templateParser } from 'angular-eslint';
import { ESLint, Linter } from 'eslint';
import { test } from 'vitest';

const linter = new Linter();
const ruleId = 'workspace/max-logical-nesting';
const root = resolve(import.meta.dirname, '../../../../..');
const resolved = await new ESLint({ cwd: root }).calculateConfigForFile('tools/development/fixture.mjs');
const workspace = resolved.plugins.workspace;

function verify(source, { angular = false, max } = {}) {
  const config = {
    files: ['**/*.js', '**/*.html'],
    languageOptions: angular ? { parser: templateParser } : {},
    plugins: { workspace },
    rules: { [ruleId]: max === undefined ? 'error' : ['error', { max }] },
  };

  return linter.verify(source, config, angular ? 'example.html' : 'example.js');
}

test('allows flat chains and two levels of logical groups', () => {
  for (const expression of ['a && (b && (c && d))', 'a && (b || c)', '(a ?? b) && (c || d)', 'a || f(b && (c || d))']) {
    assert.deepEqual(verify(expression), []);
  }
});

test('reports the outermost group once, including across negation and parentheses', () => {
  for (const expression of ['a || (b && (c || d))', 'a || !(b && (c ?? d))', '((a || b) && c) || (d && (e || f))']) {
    const messages = verify(expression);

    assert.equal(messages.length, 1);
    assert.equal(messages[0].ruleId, ruleId);
    assert.equal(messages[0].endColumn, expression.length + 1);
    assert.match(messages[0].message, /3 levels/);
  }

  assert.equal(verify('a || (b && (c || (d && e)))').length, 1);
  assert.equal(verify('f(a || (b && (c || d)), e || (f && (g || h)))').length, 2);
});

test('supports a configurable maximum', () => {
  assert.deepEqual(verify('a || (b && (c || d))', { max: 3 }), []);
  assert.equal(verify('a && (b || c)', { max: 1 })[0].ruleId, ruleId);
});

test('applies the same depth to Angular template expressions', () => {
  assert.deepEqual(verify('@if (a && (b || c)) { <span></span> }', { angular: true }), []);
  assert.deepEqual(verify('@if (a > 0 && (b || c)) { <span></span> }', { angular: true }), []);
  const messages = verify('<div [hidden]="a || !(b && (c ?? d))"></div>', { angular: true });

  assert.equal(messages.length, 1);
  assert.equal(messages[0].ruleId, ruleId);
  assert.match(messages[0].message, /3 levels/);
});
