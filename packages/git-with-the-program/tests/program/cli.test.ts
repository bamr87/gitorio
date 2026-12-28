// Implements tests for: docs/spec/07-program-sync.md §5 — the `gwtp program` command, over a real
// repository and with the patch applied by real git, because "a person can apply it" is the claim.

import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { run } from '../../src/cli/commands/program.js';
import { run as validate } from '../../src/cli/commands/validate.js';

let repo: string;
let stdout: string;
let stderr: string;

const git = (args: readonly string[], input?: string): string =>
  execFileSync(
    'git',
    [
      '-c',
      'user.name=Amr',
      '-c',
      'user.email=amr@example.com',
      '-c',
      'commit.gpgSign=false',
      ...args,
    ],
    {
      cwd: repo,
      encoding: 'utf8',
      input: input ?? '',
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
    }
  );

async function program(...args: string[]): Promise<{ code: number; out: string; err: string }> {
  stdout = '';
  stderr = '';
  const code = await run([...args, '--root', repo]);
  return { code, out: stdout, err: stderr };
}

const constitution = (rules: readonly string[]): void =>
  writeFileSync(
    join(repo, 'docs', 'constitution.md'),
    `## 1. Missions\n\nBe small.\n\n## 2. Invariants\n\n${rules.map((r) => `- ${r}`).join('\n')}\n`
  );

const store = (name: string): string => join(repo, '.program', name);

beforeEach(() => {
  vi.spyOn(process.stdout, 'write').mockImplementation((c) => ((stdout += String(c)), true));
  vi.spyOn(process.stderr, 'write').mockImplementation((c) => ((stderr += String(c)), true));
  repo = mkdtempSync(join(tmpdir(), 'gwtp-program-'));
  mkdirSync(join(repo, 'docs'));
  mkdirSync(join(repo, 'src'));
  writeFileSync(join(repo, 'src', 'a.ts'), 'export {};\n');
  constitution(['Code in `src/` has a test.', 'CI is green before merge.']);
  git(['init', '--quiet', '--initial-branch=main']);
  git(['add', '.']);
  git(['commit', '--quiet', '-m', 'base']);
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(repo, { recursive: true, force: true });
});

describe('gwtp program', () => {
  it('init → apply → hand-written rule → constitution edit → check → sync → apply → check', async () => {
    const init = await program('init');
    expect(init.code).toBe(0);
    expect(existsSync(store(''))).toBe(false); // it proposes; it does not write
    git(['apply'], init.out);
    expect(await validate(['--root', repo])).toBe(0);
    expect((await program('sync', '--check')).code).toBe(0);

    const byHand =
      '- id: INV-050\n  statement: Prices are stored in cents\n  class: behavior\n  scope: ["src/**"]\n  enforcement: judgment\n  precision: 0.9\n  budget: 1.0\n  half_life: 90d\n  status: ratified\n  provenance: [issue#7]\n';
    appendFileSync(store('invariants.yaml'), byHand);
    expect((await program('sync', '--check')).code).toBe(0); // a manual rule is not drift

    constitution(['Code in `src/` has a test that fails without it.', 'No secrets in git.']);
    const drift = await program('sync', '--check');
    expect(drift.code).toBe(1);
    expect(drift.err).toContain('~ CAND-001  reworded');
    expect(drift.err).toContain('+ CAND-051  new rule: No secrets in git.');
    expect(drift.err).toContain('- CAND-002  no longer in the constitution');

    git(['apply'], (await program('sync')).out);
    expect((await program('sync', '--check')).code).toBe(0);
    expect(await validate(['--root', repo])).toBe(0);
    expect(readFileSync(store('invariants.yaml'), 'utf8')).toContain(byHand);

    const shown = JSON.parse((await program('show', '--json')).out) as {
      assertions: { id: string; source: string }[];
    };
    expect(shown.assertions.map((a) => [a.id, a.source])).toEqual([
      ['CAND-001', 'constitution'],
      ['INV-050', 'manual'],
      ['CAND-051', 'constitution'],
    ]);
  });

  it('--out writes a draft elsewhere, and refuses the program store', async () => {
    const dir = join(repo, 'draft');
    expect((await program('init', '--out', dir)).code).toBe(0);
    expect(existsSync(join(dir, 'invariants.yaml'))).toBe(true);
    const refused = await program('init', '--out', store(''));
    expect(refused.code).toBe(1);
    expect(refused.err).toContain('INV-001');
    expect(existsSync(store(''))).toBe(false);
  });

  it('fails with a reason: no constitution, no program, an existing program', async () => {
    expect((await program('sync')).err).toContain('Start with `gwtp program init`');
    expect((await program('init', '--constitution', 'nope.md')).err).toContain(
      'no constitution at'
    );
    git(['apply'], (await program('init')).out);
    expect((await program('init')).err).toContain('already exists');
  });

  it('usage errors exit 2', async () => {
    expect((await program('nope')).code).toBe(2);
    expect((await program('show', '--check')).code).toBe(2);
    expect((await program('sync', '--check', '--out', 'x')).code).toBe(2);
  });
});
