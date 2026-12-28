// Implements tests for: .program/invariants.yaml INV-001, when this package is a subfolder of a
// larger repository (it lives in bamr87/gitorio as packages/git-with-the-program).
//
// These run REAL git, unlike tests/check-inv001.test.ts. What they guard is what git prints: it
// names paths from the top of the repository, and it ignores `--relative` for a merge commit.
// A recorded fake would only repeat whatever its author believed about that.

import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { main } from '../scripts/check-inv001.js';

const HUMAN = { name: 'Amr', email: 'amr@example.com' };
const BOT = {
  name: 'github-actions[bot]',
  email: '41898282+github-actions[bot]@users.noreply.github.com',
};

let repo: string;
let pkg: string;
let err: string;

function git(who: { name: string; email: string }, ...args: string[]): string {
  return execFileSync(
    'git',
    [
      '-c',
      `user.name=${who.name}`,
      '-c',
      `user.email=${who.email}`,
      '-c',
      'commit.gpgSign=false',
      ...args,
    ],
    {
      cwd: repo,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      // The developer's own config (hooks, signing, diff.relative) must not decide the result.
      env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
    }
  );
}

const check = (range: string): number => main(['--range', range], {}, pkg);

beforeEach(() => {
  err = '';
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  vi.spyOn(process.stderr, 'write').mockImplementation((c) => ((err += String(c)), true));

  repo = mkdtempSync(join(tmpdir(), 'gwtp-inv001-'));
  pkg = join(repo, 'packages', 'gwtp');
  mkdirSync(join(pkg, '.program'), { recursive: true });
  mkdirSync(join(repo, '.program'));
  writeFileSync(join(pkg, '.program', 'scope.yaml'), 'claims: []\n');
  writeFileSync(join(repo, '.program', 'scope.yaml'), 'claims: []\n');
  git(HUMAN, 'init', '--quiet', '--initial-branch=main');
  git(HUMAN, 'add', '.');
  git(HUMAN, 'commit', '--quiet', '-m', 'base');
  git(HUMAN, 'tag', 'base');
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(repo, { recursive: true, force: true });
});

describe('INV-001 in a subfolder of a larger repository', () => {
  it('catches a bot that edits the program', () => {
    appendFileSync(join(pkg, '.program', 'scope.yaml'), '# bot\n');
    git(BOT, 'commit', '--quiet', '-am', 'chore: tidy');
    expect(check('base..HEAD')).toBe(1);
    expect(err).toContain('.program/scope.yaml');
  });

  it('catches it when diff.relative is on', () => {
    git(HUMAN, 'config', 'diff.relative', 'true');
    appendFileSync(join(pkg, '.program', 'scope.yaml'), '# bot\n');
    git(BOT, 'commit', '--quiet', '-am', 'chore: tidy');
    expect(check('base..HEAD')).toBe(1);
  });

  it('catches a bot that edits the program while resolving a merge conflict', () => {
    const scope = join(pkg, '.program', 'scope.yaml');
    git(HUMAN, 'switch', '--quiet', '-c', 'side');
    writeFileSync(scope, 'claims: [side]\n');
    git(HUMAN, 'commit', '--quiet', '-am', 'side');
    git(HUMAN, 'switch', '--quiet', 'main');
    writeFileSync(scope, 'claims: [main]\n');
    git(HUMAN, 'commit', '--quiet', '-am', 'main');
    expect(() => git(BOT, 'merge', '--quiet', 'side')).toThrow();
    writeFileSync(scope, 'claims: [neither]\n');
    git(BOT, 'commit', '--quiet', '-am', 'Merge side');

    expect(check('base..HEAD')).toBe(1);
    expect(err).toContain('1 of 3 commit(s)');
  });

  it('lets a person edit the program', () => {
    appendFileSync(join(pkg, '.program', 'scope.yaml'), '# reviewed\n');
    git(HUMAN, 'commit', '--quiet', '-am', 'program: amend scope');
    expect(check('base..HEAD')).toBe(0);
  });

  it("does not judge a bot's change to the containing repository's own .program/", () => {
    appendFileSync(join(repo, '.program', 'scope.yaml'), '# bot\n');
    git(BOT, 'commit', '--quiet', '-am', 'chore: tidy');
    expect(check('base..HEAD')).toBe(0);
  });
});
