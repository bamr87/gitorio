// Tests: `gwtp judge` end to end — `--all`, the typed question and its answer, and a program that
// sits in a subfolder of its repository (ADR-0010, BL-20261224-02).

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { run } from '../../src/cli/commands/judge.js';

const rule = (id: string, statement: string, extra: string): string =>
  `- id: ${id}\n  statement: ${JSON.stringify(statement)}\n  class: convention\n  scope: ["src/core/**"]\n  precision: 0.5\n  budget: 3.0\n  half_life: 90d\n  provenance: [charter]\n${extra}`;

const PROGRAM = [
  rule(
    'INV-001',
    'The core must not import `vscode`',
    '  enforcement: deterministic\n  status: ratified\n  check: { kind: forbidden-imports, modules: [vscode] }\n'
  ),
  rule(
    'INV-002',
    'The core must not touch the network',
    '  enforcement: deterministic\n  status: ratified\n  check: { kind: forbidden-imports, modules: [net, http] }\n'
  ),
  rule(
    'CAND-003',
    'Commands stay thin; logic belongs below them',
    '  enforcement: judgment\n  status: inferred\n'
  ),
  rule(
    'INV-004',
    'A rule a person is arguing about',
    '  enforcement: judgment\n  status: contested\n'
  ),
].join('');

let dir: string;
let stdout: string;
let stderr: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'gwtp-judge-cli-'));
  stdout = '';
  stderr = '';
  vi.spyOn(process.stdout, 'write').mockImplementation((s) => ((stdout += String(s)), true));
  vi.spyOn(process.stderr, 'write').mockImplementation((s) => ((stderr += String(s)), true));
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

function write(path: string, text: string): string {
  const file = join(dir, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
}

const breach = (path: string): string =>
  `diff --git a/${path} b/${path}\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1,1 @@\n+import * as vscode from 'vscode';\n`;

describe('gwtp judge --all', () => {
  it('says which rules a change breaks, keeps and leaves undecided, and skips a contested one', async () => {
    write('.program/invariants.yaml', PROGRAM);
    const diff = write('x.diff', breach('src/core/a.ts'));
    expect(await run(['--all', '--diff', diff, '--repo', dir]), stderr).toBe(0);
    expect(stdout).toContain('3 rule(s), 1 hunk(s): 1 broken, 1 kept, 1 undecided, 0 not touched');
    expect(stdout).toMatch(/broken\s+INV-001 {2}breach {2}src\/core\/a\.ts:1/);
    expect(stdout).toMatch(/kept\s+INV-002/);
    expect(stdout).toMatch(/undecided\s+CAND-003 \(inferred\)/);
    expect(stdout).not.toContain('INV-004');
  });

  it('takes no id and no question', async () => {
    expect(await run(['INV-001', '--all', '--diff', '-'])).toBe(2);
    expect(await run(['--all', '--question', '--diff', '-'])).toBe(2);
  });
});

describe('a typed question for JEV', () => {
  it('prints the request, reads the answer as advice, and leaves the verdict alone', async () => {
    write('.program/invariants.yaml', PROGRAM);
    const diff = write('x.diff', breach('src/core/a.ts'));
    expect(await run(['CAND-003', '--diff', diff, '--repo', dir, '--question']), stderr).toBe(0);
    const request = JSON.parse(stdout) as {
      questions: Record<string, { type: string; criteria: object }>;
    };
    const pick: Record<string, string> = { verdict: 'drift', where: 'h1' };
    const answers = Object.fromEntries(
      Object.entries(request.questions).map(([name, q]) => {
        const p = (chosen: string, all: readonly string[]) =>
          Object.fromEntries(all.map((o) => [o, o === chosen ? 1 : 0]));
        if (q.type === 'score')
          return [name, { type: 'score', score: 2, probabilities: p('2', ['0', '1', '2', '3']) }];
        const chosen = pick[name.split('_')[1] as string] as string;
        return [
          name,
          { type: 'choice', choice: chosen, probabilities: p(chosen, Object.keys(q.criteria)) },
        ];
      })
    );
    const reply = write('reply.json', JSON.stringify({ model: 'fixture', answers }));

    stdout = '';
    expect(await run(['CAND-003', '--diff', diff, '--repo', dir, '--answer', reply]), stderr).toBe(
      0
    );
    expect(stdout).toMatch(/verdict\s+abstain/);
    expect(stdout).toMatch(/advice\s+drift \(breach\)/);
    expect(stdout).toContain('nothing acts on this');

    stdout = '';
    expect(
      await run(['CAND-003', '--diff', diff, '--repo', dir, '--answer', reply, '--json'])
    ).toBe(0);
    expect(JSON.parse(stdout)).toMatchObject({
      outcome: 'open',
      verdict: { verdict: 'abstain' },
      advice: {
        mode: 'shadow',
        decision_id: null,
        tokens: null,
        verdict: { verdict: 'drift', severity: 'breach' },
      },
    });

    // The same answer about another change is refused.
    const other = write('y.diff', breach('src/core/b.ts'));
    expect(await run(['CAND-003', '--diff', other, '--repo', dir, '--answer', reply])).toBe(1);
    expect(stderr).toContain('does not answer the question');
  });
});

describe('a program in a subfolder of its repository', () => {
  beforeEach(() => {
    execFileSync('git', ['init', '-q', dir]);
    write('packages/engine/.program/invariants.yaml', PROGRAM);
  });
  const judge = async (path: string, ...flags: readonly string[]) => {
    const diff = write('x.diff', breach(path));
    expect(
      await run([
        'INV-001',
        '--diff',
        diff,
        '--repo',
        join(dir, 'packages/engine'),
        '--json',
        ...flags,
      ]),
      stderr
    ).toBe(0);
    return JSON.parse(stdout) as {
      verdict: { verdict: string; evidence?: string[] };
      diff: { outsideProgram: number };
    };
  };

  it('reads the paths git writes, which start at the top of the repository', async () => {
    const r = await judge('packages/engine/src/core/a.ts');
    expect(r.verdict).toMatchObject({ verdict: 'drift', evidence: ['src/core/a.ts:1'] });
  });

  it('does not judge a file of the same name in another package, and says it left it out', async () => {
    const r = await judge('src/core/a.ts');
    expect(r.verdict.verdict).toBe('abstain');
    expect(r.diff.outsideProgram).toBe(1);
  });

  it('takes `git diff --relative` output with --relative', async () => {
    expect((await judge('src/core/a.ts', '--relative')).verdict.verdict).toBe('drift');
  });

  it('writes nothing to .program/ (INV-001)', async () => {
    await judge('packages/engine/src/core/a.ts');
    expect(readFileSync(join(dir, 'packages/engine/.program/invariants.yaml'), 'utf8')).toBe(
      PROGRAM
    );
  });
});
