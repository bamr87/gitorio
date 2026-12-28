// Tests: a rule is judged by its own check, and what no check can settle becomes a typed question
// for JEV whose answer is advice (ADR-0010; src/judge/rule.ts, src/judge/typed.ts).

import { describe, expect, it } from 'vitest';

import {
  isViolation,
  parseAssertionId,
  parsePathGlob,
  parseUnifiedDiff,
  sealEvidence,
  unwrap,
  type Enforcement,
  type PathGlob,
  type RuleCheck,
  type SealedEvidence,
} from '../../src/core/index.js';
import { judgeRule, readAnswer, ruleQuestion, type RuleQuestion } from '../../src/judge/index.js';

const glob = (s: string): PathGlob => unwrap(parsePathGlob(s));

/** One new file, as git writes it. */
const added = (path: string, ...lines: readonly string[]): string =>
  [
    `diff --git a/${path} b/${path}`,
    '--- /dev/null',
    `+++ b/${path}`,
    `@@ -0,0 +1,${lines.length} @@`,
    ...lines.map((l) => `+${l}`),
    '',
  ].join('\n');

function seal(diff: string, check: RuleCheck | null, scope = 'src/core/**'): SealedEvidence {
  return unwrap(
    sealEvidence({
      assertion: {
        id: unwrap(parseAssertionId('INV-007')),
        statement: 'Pure layer must not import `vscode`, `fs`, `net` or `zlib`',
        class: 'convention',
        scope: [glob(scope)],
        ...(check === null ? {} : { check }),
      },
      charterExcerpt: 'The core is compiled into the webview bundle.',
      hunks: parseUnifiedDiff(diff),
      ring: 'hunk',
      precedent: null,
    })
  );
}

const PURE: RuleCheck = { kind: 'forbidden-imports', modules: ['vscode', 'fs', 'net', 'zlib'] };
const rule = async (
  diff: string,
  check: RuleCheck | null,
  enforcement: Enforcement = 'deterministic'
) => judgeRule(enforcement, seal(diff, check));

describe('a rule is judged by its own check', () => {
  it('finds the import the rule names: the label-studio case that used to come back `aligned`', async () => {
    const r = await rule(added('src/core/zz.ts', "import * as vscode from 'vscode';"), PURE);
    expect(r.outcome).toBe('ruled');
    if (!isViolation(r.verdict)) throw new Error(`expected a violation, got ${r.verdict.verdict}`);
    expect(r.verdict.severity).toBe('breach');
    expect(r.verdict.evidence.map((c) => c.source)).toEqual(['src/core/zz.ts:1']);
    expect(r.verdict.rationale).toContain('forbidden import');
    expect(r.verdict.rationale).not.toContain('DeliveryPort'); // the forge remedy is not this rule's
  });

  it.each([
    ["import { readFile } from 'node:fs/promises';", 'drift'],
    ["const z = require('zlib');", 'drift'],
    ["import type { Uri } from 'vscode';", 'drift'],
    ["import { x } from 'vscode-uri';", 'aligned'],
    ["import { x } from './fs.js';", 'aligned'],
    ["import { Octokit } from 'octokit';", 'aligned'], // not what this rule forbids
  ])('%s → %s', async (line, verdict) => {
    expect((await rule(added('src/core/zz.ts', line), PURE)).verdict.verdict).toBe(verdict);
  });

  it('resolves a relative import before matching `paths`', async () => {
    const check: RuleCheck = {
      kind: 'forbidden-imports',
      paths: [glob('src/adapters/**'), glob('src/ui.ts')],
    };
    const of = async (line: string) =>
      (await rule(added('src/core/a/b.ts', line), check)).verdict.verdict;
    expect(await of("import { a } from '../../adapters/github/x.js';")).toBe('drift');
    expect(await of("import { a } from '../../ui.js';")).toBe('drift');
    expect(await of("import { a } from '../adapters/x.js';")).toBe('aligned'); // src/core/adapters
    expect(await of("import { a } from 'src/adapters';")).toBe('aligned'); // a package, not a path
  });

  it('`third-party` allows the standard library and the repository itself', async () => {
    const check: RuleCheck = { kind: 'forbidden-imports', sets: ['third-party'] };
    const of = async (line: string) =>
      (await rule(added('src/core/a.ts', line), check)).verdict.verdict;
    expect(await of("import leftPad from 'left-pad';")).toBe('drift');
    for (const from of ['node:path', 'fs', './b.js', '@/b', '~/b', '#b']) {
      expect(await of(`import b from '${from}';`), from).toBe('aligned');
    }
  });

  it('never says `aligned` about a rule it could not read', async () => {
    const breach = added('src/core/zz.ts', "import * as vscode from 'vscode';");
    expect(await rule(breach, null)).toMatchObject({
      outcome: 'open',
      judge: null,
      verdict: { verdict: 'abstain' },
    });

    const python = await rule(added('src/core/zz.py', 'import fs'), PURE);
    expect(python).toMatchObject({ outcome: 'open', verdict: { verdict: 'abstain' } });
    expect((python.verdict as { rationale: string }).rationale).toContain('src/core/zz.py');

    expect((await rule(added('src/core/README.md', 'text'), PURE)).verdict.verdict).toBe('abstain');
    expect((await rule(added('docs/x.ts', "import 'vscode';"), PURE)).outcome).toBe('untouched');
  });

  it('lets a check settle a rule only when a person says it covers the whole of it', async () => {
    const clean = added('src/core/zz.ts', 'export const x = 1;');
    expect((await rule(clean, PURE, 'deterministic')).verdict.verdict).toBe('aligned');
    for (const e of ['hybrid', 'judgment'] as const) {
      expect(await rule(clean, PURE, e)).toMatchObject({
        outcome: 'open',
        verdict: { verdict: 'abstain' },
      });
    }
    // What a partial check does find is still broken.
    const breach = added('src/core/zz.ts', "import * as vscode from 'vscode';");
    expect((await rule(breach, PURE, 'hybrid')).verdict.verdict).toBe('drift');
  });
});

// ═══════════════════════════════════════════════════════════════════════════
//  The typed question
// ═══════════════════════════════════════════════════════════════════════════

const DIFF =
  added('src/core/a.ts', 'export const a = 1;', 'export const b = 2;') +
  added('src/core/b.ts', 'export const c = 3;');

function ask(diff = DIFF): { q: RuleQuestion; sealed: SealedEvidence } {
  const sealed = seal(diff, null);
  return { q: unwrap(ruleQuestion(sealed)), sealed };
}

/** A System One response in the shape JEV returns. */
function reply(
  q: RuleQuestion,
  verdict: string,
  where: string,
  level: number
): Record<string, unknown> {
  const choice = (name: string, pick: string): object => {
    const options = Object.keys((q.request.questions[name] as { criteria: object }).criteria);
    const rest = 0.1 / (options.length - 1);
    return {
      type: 'choice',
      choice: pick,
      probabilities: Object.fromEntries(options.map((o) => [o, o === pick ? 0.9 : rest])),
      confidence: 0.1,
    };
  };
  return {
    model: 'fixture-model',
    answers: {
      [q.names.verdict]: choice(q.names.verdict, verdict),
      [q.names.where]: choice(q.names.where, where),
      [q.names.severity]: {
        type: 'score',
        score: level,
        probabilities: Object.fromEntries(
          [0, 1, 2, 3].map((i) => [String(i), i === level ? 1 : 0])
        ),
      },
    },
    usage: { input_tokens: 400, output_tokens: 3 },
    jev: { decision_id: 'd-1', mode: 'shadow', latency_ms: 12, recorded: true },
  };
}

describe('what no check can settle, as a typed question for JEV', () => {
  it('asks three typed questions about the rule and the hunks in its scope, and nothing else', () => {
    const { q } = ask(DIFF + added('docs/out-of-scope.md', 'x'));
    expect(Object.keys(q.request).sort()).toEqual(['questions', 'state']);
    expect(Object.values(q.request.questions).map((x) => x.type)).toEqual([
      'choice',
      'choice',
      'score',
    ]);
    expect(JSON.stringify(q.request)).not.toContain('out-of-scope');
    expect(JSON.stringify(q.request)).not.toMatch(/author|precision|budget|accumulator/i); // INV-003
  });

  it('names each question after the rule and a digest, so an answer to another diff is refused', () => {
    const { q, sealed } = ask();
    expect(q.names.verdict).toMatch(/^INV-007_verdict_[0-9a-f]{12}$/);
    const other = ask(added('src/core/a.ts', 'export const a = 2;'));
    expect(readAnswer(q, sealed, reply(other.q, 'aligned', 'none', 0)).ok).toBe(false);
  });

  it('reads a `drift` answer as a cited, anchored verdict, with the confidence JEV would compute', () => {
    const { q, sealed } = ask();
    const a = unwrap(readAnswer(q, sealed, reply(q, 'drift', 'h1', 1)));
    if (!isViolation(a.verdict)) throw new Error('expected a violation');
    expect(a.verdict.evidence.map((c) => c.source)).toEqual(['src/core/a.ts:1-2']);
    expect(a.verdict.severity).toBe('bends');
    expect(a.verdict.confidence).toBeCloseTo((0.9 - 1 / 3) / (2 / 3)); // not the server's 0.1
    expect(a).toMatchObject({
      model: 'fixture-model',
      decisionId: 'd-1',
      tokens: { input: 400, output: 3 },
    });
  });

  it('turns a `drift` that points at no hunk into an abstention (INV-004)', () => {
    const { q, sealed } = ask();
    expect(unwrap(readAnswer(q, sealed, reply(q, 'drift', 'none', 3))).verdict.verdict).toBe(
      'abstain'
    );
  });

  it('says a token count is missing rather than zero', () => {
    const { q, sealed } = ask();
    const { usage: _u, jev: _j, ...bare } = reply(q, 'aligned', 'none', 0);
    expect(unwrap(readAnswer(q, sealed, bare))).toMatchObject({ tokens: null, decisionId: null });
  });

  it('refuses an answer that is not one that was offered', () => {
    const { q, sealed } = ask();
    const broken = (f: (v: Record<string, unknown>) => void): boolean => {
      const r = reply(q, 'drift', 'h1', 2);
      f(
        (r['answers'] as Record<string, Record<string, unknown>>)[q.names.verdict] as Record<
          string,
          unknown
        >
      );
      return readAnswer(q, sealed, r).ok;
    };
    expect(broken(() => undefined)).toBe(true);
    expect(broken((v) => (v['choice'] = 'aligned'))).toBe(false); // not the likeliest
    expect(broken((v) => (v['choice'] = 'regression'))).toBe(false);
    expect(broken((v) => (v['probabilities'] = { aligned: 0.5, drift: 0.9, abstain: 0 }))).toBe(
      false
    );
    expect(broken((v) => (v['probabilities'] = { aligned: 0, drift: 1 }))).toBe(false);
    expect(broken((v) => (v['type'] = 'noul'))).toBe(false);
    for (const raw of [null, [], 'drift', {}, { answers: {} }])
      expect(readAnswer(q, sealed, raw).ok).toBe(false);
  });

  it('refuses a change too big for one question, and never cuts it', () => {
    const big = ruleQuestion(
      seal(added('src/core/a.ts', `export const s = '${'x'.repeat(70_000)}';`), null)
    );
    expect(!big.ok && big.error.message).toContain('smaller diff');
    const many = Array.from({ length: 64 }, (_, i) =>
      added(`src/core/f${i}.ts`, 'export {};')
    ).join('');
    expect(ruleQuestion(seal(many, null)).ok).toBe(false);
    expect(ruleQuestion(seal(added('docs/x.md', 'x'), null)).ok).toBe(false);
  });
});
