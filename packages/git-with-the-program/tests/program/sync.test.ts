// Implements tests for: docs/spec/07-program-sync.md §2–§4 — reading the constitution, and the
// edit that brings `.program/` in step with it.

import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';

import { decodeInvariantsFile, type Assertion } from '../../src/core/index.js';
import { parseConstitution, type Constitution } from '../../src/program/constitution.js';
import {
  applySync,
  charterSpan,
  derivedMark,
  planSync,
  scopeFromText,
  syncCharter,
} from '../../src/program/sync.js';

const PATH = 'docs/constitution.md';
const TREE = ['src/core/a.ts', 'src/README.md', 'CHANGELOG.md'];

const text = (rules: readonly string[], mission = 'Do one thing well.'): string =>
  `# demo — Constitution\n\n## 1. Missions\n\n${mission}\n\n## 2. Invariants (non-negotiable)\n\n${rules.map((r) => `- ${r}`).join('\n')}\n\n## 3. Authority\n\n- Not a rule: this bullet is in another section.\n`;

function read(markdown: string): Constitution {
  const r = parseConstitution(markdown, PATH);
  if (!r.ok) throw new Error(r.error.message);
  return r.value;
}
function load(yaml: string): readonly Assertion[] {
  const r = decodeInvariantsFile(parseYaml(yaml));
  if (!r.ok) throw new Error(JSON.stringify(r.error));
  return r.value;
}
function step(
  yaml: string,
  rules: readonly string[]
): { yaml: string; kinds: Record<string, string> } {
  const c = read(text(rules));
  const plan = planSync(c, load(yaml), TREE);
  const next = applySync(yaml, plan, PATH);
  if (!next.ok) throw new Error(next.error.message);
  const kinds = Object.fromEntries(
    plan.entries.map((e) => [e.kind === 'added' ? e.id : e.assertion.id, e.kind])
  );
  return { yaml: next.value, kinds };
}

const CORE = '`src/core/` imports nothing from outside the package.';
const LOG = 'Never edit `CHANGELOG.md` by hand; release-please writes it.';
const GREEN = 'CI is green before anything merges.';

const MANUAL = `- id: INV-001
  statement: Amr approves every change to billing      # agreed on a call
  class: behavior
  scope: ["src/billing/**"]
  enforcement: judgment
  precision: 0.9
  budget: 1.0
  half_life: 180d
  status: ratified
  provenance: [issue#12]
`;

describe('parseConstitution', () => {
  it('reads the bullets of the Invariants section and nothing else', () => {
    const c = read(text([CORE, GREEN]));
    expect(c.rules.map((r) => r.statement)).toEqual([CORE, GREEN]);
    expect(c.mission).toBe('Do one thing well.');
  });

  it('joins a wrapped bullet, reduces links to words, and lifts the source note out', () => {
    const c = read(
      text([
        'Every loop has a kill switch,\n  set in one place. _(amendment [0014](amendments/0014.md))_',
      ])
    );
    expect(c.rules[0]).toMatchObject({
      statement: 'Every loop has a kill switch, set in one place.',
      sourceNote: 'amendment 0014',
    });
  });

  it('ignores rules inside a comment or a code fence, and a rule stated twice', () => {
    const c = read(
      text([
        CORE,
        `${GREEN}\n\n<!--\n- A commented-out rule.\n-->\n\n~~~\n- An example rule.\n~~~\n`,
        CORE,
      ])
    );
    expect(c.rules.map((r) => r.statement)).toEqual([CORE, GREEN]);
  });

  it('refuses a document with no Invariants section instead of guessing at one', () => {
    const r = parseConstitution('# Law\n\n## 2. Tech Stack (Locked)\n\n- Python only.\n', PATH);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error.message).toContain('no "Invariants" section');
  });
});

describe('scopeFromText', () => {
  it('scopes a rule to the tracked files and folders it names', () => {
    expect(
      scopeFromText('Keep `src/core/` pure; see `src/README.md`, `npm test` and `gone/`.', TREE)
    ).toEqual(['src/core/**', 'src/README.md']);
  });
});

describe('planSync and applySync', () => {
  const first = step('', [CORE, LOG, GREEN]).yaml;

  it('derives one unenforced assertion per rule, and says when a scope needs a person', () => {
    const rows = load(first);
    expect(rows.map((a) => [a.id, a.status, a.scope.join()])).toEqual([
      ['CAND-001', 'inferred', 'src/core/**'],
      ['CAND-002', 'inferred', 'CHANGELOG.md'],
      ['CAND-003', 'inferred', '**'],
    ]);
    expect(first.match(/# REVIEW/g)).toHaveLength(1);
  });

  it('settles: a second run changes nothing', () => {
    const again = step(first, [CORE, LOG, GREEN]);
    expect(again.yaml).toBe(first);
    expect(new Set(Object.values(again.kinds))).toEqual(new Set(['unchanged']));
  });

  it('keeps the id, scope, weights and status a person set when a rule is reworded', () => {
    const tuned = first
      .replace('id: CAND-003', 'id: INV-003')
      .replace(
        'scope: ["**"]            # REVIEW: the rule names no path in this repository',
        'scope: [".github/**"]'
      )
      .replace(/(id: INV-003[\s\S]*?precision: )0\.5([\s\S]*?status: )inferred/, '$10.9$2ratified');
    const r = step(tuned, [CORE, LOG, 'CI is green before anything merges into main.']);
    expect(r.kinds).toEqual({
      'CAND-001': 'unchanged',
      'CAND-002': 'unchanged',
      'INV-003': 'reworded',
    });
    const a = load(r.yaml).find((x) => x.id === 'INV-003');
    expect(a).toMatchObject({
      statement: 'CI is green before anything merges into main.',
      status: 'ratified',
      precision: 0.9,
      scope: ['.github/**'],
    });
  });

  it('retires a ratified assertion whose rule is gone, and drops one that was never law', () => {
    const ratified = first
      .replace('id: CAND-002', 'id: INV-002')
      .replace(/(id: INV-002[\s\S]*?status: )inferred/, '$1ratified');
    const r = step(ratified, [GREEN]);
    expect(r.kinds).toEqual({
      'INV-002': 'removed',
      'CAND-001': 'removed',
      'CAND-003': 'unchanged',
    });
    expect(load(r.yaml).map((a) => [a.id, a.status])).toEqual([
      ['INV-002', 'retired'],
      ['CAND-003', 'inferred'],
    ]);
  });

  it('leaves an assertion written by hand exactly as it is, and numbers around it', () => {
    const r = step(MANUAL, [CORE]);
    expect(r.yaml.startsWith(MANUAL)).toBe(true);
    expect(load(r.yaml).map((a) => [a.id, derivedMark(a) === null])).toEqual([
      ['INV-001', true],
      ['CAND-002', false],
    ]);
    expect(step(r.yaml, []).yaml.trimEnd()).toBe(MANUAL.trimEnd());
  });

  it('reports a rule the program retired but the constitution still has, and changes nothing', () => {
    const retired = first
      .replace('id: CAND-001', 'id: INV-001')
      .replace(/(id: INV-001[\s\S]*?status: )inferred/, '$1retired');
    const r = step(retired, [CORE, LOG, GREEN]);
    expect(r.kinds['INV-001']).toBe('conflict');
    expect(r.yaml).toBe(retired);
  });

  it('refuses to edit an entry it cannot read back, rather than guess', () => {
    const folded = first.replace(
      /statement: "CI is green[^\n]*/,
      'statement: >-\n    CI is green before anything merges.'
    );
    const plan = planSync(
      read(text([CORE, LOG, 'CI is green before anything merges into main.'])),
      load(folded),
      TREE
    );
    const r = applySync(folded, plan, PATH);
    expect(!r.ok && r.error.message).toContain('edit it by hand');
  });

  it('handles a statement holding a quote, a hash and a colon', () => {
    const odd = 'Say "why" in the PR: link issue #12, never `# noqa`.';
    const a = step('[]\n', [odd]).yaml;
    expect(load(a)[0]?.statement).toBe(odd);
    const b = step(a, ['Say "why" in the PR: link issue #13, never `# noqa`.']);
    expect(b.kinds).toEqual({ 'CAND-001': 'reworded' });
    expect(load(b.yaml)[0]?.statement).toContain('#13');
  });

  it('leaves an empty program that still parses', () => {
    expect(load(step(first, []).yaml)).toEqual([]);
  });
});

describe('syncCharter', () => {
  it('refreshes the missions between its markers and keeps the prose around them', () => {
    const before = `# Charter\n\n${charterSpan(read(text([CORE])))}\n\nWritten by hand.\n`;
    const after = syncCharter(before, read(text([CORE], 'Do $& two things.')));
    expect(after).toContain('Do $& two things.');
    expect(after).not.toContain('Do one thing well.');
    expect(after).toContain('Written by hand.');
    expect(syncCharter('# By hand\n', read(text([CORE])))).toBe('# By hand\n');
  });
});
