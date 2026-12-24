// Tests: src/core/check.ts against schemas/assertion.schema.json#/properties/check (ADR-0010). The
// hand-written decoder and the schema must agree, so each case is put to both.

import { readFileSync } from 'node:fs';

import { Ajv } from 'ajv';
import { describe, expect, it } from 'vitest';

import { decodeAssertion, encodeAssertion } from '../../src/core/index.js';

const schema = JSON.parse(
  readFileSync(new URL('../../schemas/assertion.schema.json', import.meta.url), 'utf8')
) as object;
const valid = new Ajv({ allErrors: true, strict: false }).compile(schema);

const rule = (check: unknown): Record<string, unknown> => ({
  id: 'INV-009',
  statement: 'The core imports nothing from the editor',
  class: 'dependency',
  scope: ['src/core/**'],
  enforcement: 'deterministic',
  precision: 0.9,
  budget: 3,
  half_life: '90d',
  status: 'ratified',
  provenance: ['charter'],
  check,
});

describe('an assertion carries its own check', () => {
  it.each([
    [{ kind: 'forbidden-imports', modules: ['vscode', 'fs', '@scope/name', 'q'] }],
    [{ kind: 'forbidden-imports', sets: ['forge', 'third-party'], paths: ['src/adapters/**'] }],
    [{ kind: 'protected-paths', paths: ['dist/**'] }],
    [{ kind: 'schema-conformance' }],
  ])('accepts %j and writes it back unchanged', (check) => {
    expect(valid(rule(check)), JSON.stringify(valid.errors)).toBe(true);
    const a = decodeAssertion(rule(check));
    if (!a.ok) throw new Error(JSON.stringify(a.error));
    expect(JSON.parse(JSON.stringify(encodeAssertion(a.value).check))).toEqual(check);
  });

  it.each([
    ['an unknown kind', { kind: 'forbidden-words', words: ['TODO'] }],
    ['no kind', { modules: ['vscode'] }],
    ['nothing forbidden', { kind: 'forbidden-imports' }],
    ['an empty list', { kind: 'forbidden-imports', modules: [] }],
    [
      'a relative path as a module, which no import would match',
      { kind: 'forbidden-imports', modules: ['../adapters'] },
    ],
    ['a glob as a module', { kind: 'forbidden-imports', modules: ['@scope/*'] }],
    ['a trailing slash', { kind: 'forbidden-imports', modules: ['@scope/'] }],
    ['a set that does not exist', { kind: 'forbidden-imports', sets: ['everything'] }],
    ['a misspelt field', { kind: 'forbidden-imports', module: ['vscode'] }],
    ['a field of another kind', { kind: 'schema-conformance', paths: ['x/**'] }],
    ['no paths', { kind: 'protected-paths' }],
    ['a check that is not an object', 'forbidden-imports'],
  ])('refuses %s, in the schema and in the decoder', (_name, check) => {
    expect(valid(rule(check))).toBe(false);
    expect(decodeAssertion(rule(check)).ok).toBe(false);
  });

  it('is optional: a rule without one is still a rule', () => {
    const { check: _none, ...bare } = rule(null);
    expect(valid(bare)).toBe(true);
    const a = decodeAssertion(bare);
    expect(a.ok && a.value.check).toBeUndefined();
  });
});
