// Implements: docs/spec/07-program-sync.md — the `gwtp program` surface over `.program/`:
//
//   show   the assertions, and where each came from (the constitution, or a person)
//   init   a first `.program/`, derived from the constitution
//   sync   what has to change in `.program/` for it to say what the constitution says
//
// NOTHING HERE WRITES `.program/`. `init` and `sync` print a patch, or write a draft to a folder
// that is not the program store; a person applies it and commits it (INV-001). `sync --check` is
// the CI form: it writes nothing and fails when the two disagree.
//
// Exit codes: 0 success · 1 out of sync, or a failure · 2 usage error.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { parse as parseYaml } from 'yaml';

import { decodeInvariantsFile, type Assertion } from '../../core/index.js';
import { assertNotProgramPath } from '../../distill/index.js';
import { unifiedDiff } from '../../ledger/firing.js';
import { parseConstitution, type Constitution } from '../../program/constitution.js';
import {
  applySync,
  charterSpan,
  derivedMark,
  planSync,
  syncCharter,
  type SyncEntry,
  type SyncPlan,
} from '../../program/sync.js';

const STORE = '.program';
const DEFAULT_CONSTITUTION = 'docs/constitution.md';

const USAGE = [
  'gwtp program — the normative store, and keeping it in step with the constitution (spec 07)',
  '',
  'Usage:',
  '  gwtp program show  [--root DIR] [--json]',
  '  gwtp program init  [--root DIR] [--constitution FILE] [--out DIR]',
  '  gwtp program sync  [--root DIR] [--constitution FILE] [--out DIR | --check]',
  '',
  '  show    list the assertions, and whether each came from the constitution or a person',
  '  init    draft a first .program/ from the constitution',
  '  sync    the edit that makes .program/ say what the constitution says. Assertions written by',
  '          hand are never touched; on derived ones only the statement follows the constitution',
  '',
  '  --constitution FILE  relative to --root (default: docs/constitution.md)',
  '  --out DIR            write the resulting files to DIR instead of printing a patch',
  '  --check              print what differs and exit 1 when anything does; for CI',
  '',
  'init and sync never write .program/: only people change it (INV-001). Apply the patch yourself',
  'from the root of the repository, then commit it:',
  '  gwtp program sync | git apply',
  '',
].join('\n');

const out = (s: string): void => void process.stdout.write(`${s}\n`);
const say = (s: string): void => void process.stderr.write(`gwtp program: ${s}\n`);

class Stop extends Error {}

function readText(path: string): string | null {
  return existsSync(path) ? readFileSync(path, 'utf8') : null;
}

function loadAssertions(yaml: string, name: string): readonly Assertion[] {
  let raw: unknown;
  try {
    raw = parseYaml(yaml);
  } catch (e) {
    throw new Stop(`${name} is not valid YAML: ${(e as Error).message}`);
  }
  const decoded = decodeInvariantsFile(raw);
  if (!decoded.ok) {
    throw new Stop(
      `${name} is not valid:\n${decoded.error.map((x) => `  ${x.at ?? ''} ${x.message}`).join('\n')}`
    );
  }
  return decoded.value;
}

/** Tracked files, relative to `root`. Empty outside git: then no scope can be read off a rule. */
function trackedFiles(root: string): readonly string[] {
  try {
    return execFileSync('git', ['ls-tree', '-r', '-z', '--name-only', 'HEAD'], {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
      .split('\0')
      .filter((p) => p !== '');
  } catch {
    say('no commits to read here, so every new rule is scoped to the whole repository');
    return [];
  }
}

function patch(name: string, before: string | null, after: string): string {
  const path = `${STORE}/${name}`;
  if (before !== null) return unifiedDiff(path, before, after) ?? '';
  const lines = after.replace(/\n$/, '').split('\n');
  return `--- /dev/null\n+++ b/${path}\n@@ -0,0 +1,${lines.length} @@\n${lines.map((l) => `+${l}`).join('\n')}\n`;
}

function firstFiles(c: Constitution, tree: readonly string[]): Record<string, string> {
  const folders = [
    ...new Set(tree.filter((p) => p.includes('/')).map((p) => p.slice(0, p.indexOf('/')))),
  ]
    .filter((d) => d !== STORE)
    .sort();
  return {
    'charter.md': `# Charter\n\n${charterSpan(c)}\n`,
    'manifest.yaml':
      'schema_version: 0.1.0\nwatermark:\n  last_walked: null        # derived from the constitution, not distilled from history\n  last_epoch: e0\njudges: []\n',
    'precedents.yaml': '[]\n',
    'scope.yaml':
      folders.length === 0
        ? 'claims: []\n'
        : `claims:\n${folders.map((d) => `  - path: ${JSON.stringify(`${d}/**`)}\n    since: e0\n`).join('')}`,
    'trajectory.yaml': '[]\n',
  };
}

function describe(e: SyncEntry): string | null {
  switch (e.kind) {
    case 'added':
      return `+ ${e.id}  new rule: ${e.rule.statement}`;
    case 'reworded':
      return (
        `~ ${e.assertion.id}  reworded: ${e.rule.statement}` +
        (e.assertion.check === undefined
          ? ''
          : `\n      Its \`${e.assertion.check.kind}\` check was written for the old words. Read it again`)
      );
    case 'removed':
      return `- ${e.assertion.id}  no longer in the constitution: ${e.assertion.statement}`;
    case 'conflict':
      return `! ${e.assertion.id}  ${e.assertion.status} here, but still a rule on line ${e.rule.line} of the constitution. Decide which is right`;
    case 'unchanged':
      return null;
  }
}

function summary(plan: SyncPlan): string {
  const n = (k: SyncEntry['kind']): number => plan.entries.filter((e) => e.kind === k).length;
  return `${n('added')} new, ${n('reworded')} reworded, ${n('removed')} removed, ${n('conflict')} in conflict, ${n('unchanged')} unchanged; ${plan.manual.length} written by hand, untouched`;
}

interface Flags {
  readonly root?: string | undefined;
  readonly constitution?: string | undefined;
  readonly out?: string | undefined;
  readonly check?: boolean | undefined;
  readonly json?: boolean | undefined;
}

const OPTIONS = {
  root: { type: 'string' },
  constitution: { type: 'string' },
  out: { type: 'string' },
  check: { type: 'boolean' },
  json: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
} as const;

const TAKES: Readonly<Record<'show' | 'init' | 'sync', readonly string[]>> = {
  show: ['root', 'json', 'help'],
  init: ['root', 'constitution', 'out', 'help'],
  sync: ['root', 'constitution', 'out', 'check', 'help'],
};

function show(root: string, json: boolean): number {
  const yaml = readText(join(root, STORE, 'invariants.yaml'));
  if (yaml === null)
    throw new Stop(
      `no ${STORE}/invariants.yaml under ${root}. Draft one with \`gwtp program init\``
    );
  const rows = loadAssertions(yaml, `${STORE}/invariants.yaml`).map((a) => ({
    id: a.id,
    status: a.status,
    source: derivedMark(a) === null ? 'manual' : 'constitution',
    enforcement: a.enforcement,
    check: a.check?.kind ?? null,
    scope: [...a.scope],
    statement: a.statement,
  }));
  if (json) {
    out(JSON.stringify({ assertions: rows }, null, 2));
    return 0;
  }
  const enforced = rows.filter((r) => r.status === 'ratified').length;
  const derived = rows.filter((r) => r.source === 'constitution').length;
  out(
    `${rows.length} assertion(s): ${derived} from the constitution, ${rows.length - derived} written by hand; ${enforced} enforced, ${rows.filter((r) => r.check !== null).length} with a check`
  );
  for (const r of rows)
    out(
      `  ${r.id}  ${r.status}  ${r.source}  ${r.check ?? 'no check'}  ${r.scope.join(', ')}\n      ${r.statement}`
    );
  return 0;
}

function sync(mode: 'init' | 'sync', root: string, flags: Flags): number {
  const path = flags.constitution ?? DEFAULT_CONSTITUTION;
  const markdown = readText(join(root, path));
  if (markdown === null) throw new Stop(`no constitution at ${join(root, path)}`);
  const parsed = parseConstitution(markdown, path);
  if (!parsed.ok) throw new Stop(parsed.error.message);
  const constitution = parsed.value;

  const read = (name: string): string | null => readText(join(root, STORE, name));
  const before = read('invariants.yaml');
  if (mode === 'init' && existsSync(join(root, STORE)))
    throw new Stop(`${STORE}/ already exists. Use \`gwtp program sync\``);
  if (mode === 'sync' && before === null)
    throw new Stop(`no ${STORE}/invariants.yaml under ${root}. Start with \`gwtp program init\``);

  const tree = trackedFiles(root);
  const plan = planSync(
    constitution,
    before === null ? [] : loadAssertions(before, `${STORE}/invariants.yaml`),
    tree
  );
  const next = applySync(before ?? '', plan, path);
  if (!next.ok) throw new Stop(next.error.message);

  // Prove the edit before showing it: it has to decode, and a second run has to find nothing.
  const again = planSync(
    constitution,
    loadAssertions(next.value, 'the edited invariants.yaml'),
    tree
  );
  if (again.entries.some((e) => e.kind !== 'unchanged' && e.kind !== 'conflict')) {
    throw new Stop(
      `the edit would not settle (${summary(again)}). This is a bug in gwtp; nothing was written`
    );
  }

  const files: Record<string, string> = { 'invariants.yaml': next.value };
  if (mode === 'init') Object.assign(files, firstFiles(constitution, tree));
  else {
    const charter = read('charter.md');
    if (charter !== null) files['charter.md'] = syncCharter(charter, constitution);
  }

  const changed = Object.entries(files).filter(([name, text]) => text !== read(name));
  for (const e of plan.entries) {
    const line = describe(e);
    if (line !== null) process.stderr.write(`  ${line}\n`);
  }
  if (changed.some(([name]) => name === 'charter.md') && mode === 'sync')
    process.stderr.write('  ~ charter.md  the missions changed\n');
  say(summary(plan));

  if (flags.check === true) {
    if (plan.inSync && changed.length === 0) return 0;
    say(
      `${STORE}/ does not match ${path}. A person applies the fix: gwtp program sync | git apply`
    );
    return 1;
  }
  if (flags.out !== undefined) {
    const dir = assertNotProgramPath(flags.out);
    if (!dir.ok)
      throw new Stop(`--out ${flags.out} is inside ${STORE}/, which only people write (INV-001)`);
    mkdirSync(dir.value, { recursive: true });
    for (const [name, text] of Object.entries(files))
      writeFileSync(join(dir.value, name), text, 'utf8');
    say(`wrote ${Object.keys(files).length} file(s) to ${dir.value}`);
    return 0;
  }
  for (const [name, text] of changed) process.stdout.write(patch(name, read(name), text));
  return 0;
}

export async function run(argv: readonly string[]): Promise<number> {
  const [sub, ...rest] = argv;
  if (sub === undefined || sub === '--help' || sub === '-h') {
    process.stdout.write(USAGE);
    return sub === undefined ? 2 : 0;
  }
  if (sub !== 'show' && sub !== 'init' && sub !== 'sync') {
    process.stderr.write(`gwtp program: unknown subcommand \`${sub}\`\n\n${USAGE}`);
    return 2;
  }
  let flags: Flags & { help?: boolean | undefined };
  try {
    ({ values: flags } = parseArgs({
      args: [...rest],
      options: OPTIONS,
      allowPositionals: false,
      strict: true,
    }));
    for (const name of Object.keys(flags)) {
      if (!TAKES[sub].includes(name)) throw new Error(`\`${sub}\` does not take --${name}`);
    }
    if (flags.check === true && flags.out !== undefined)
      throw new Error('--check and --out exclude each other');
  } catch (e) {
    process.stderr.write(`gwtp program: ${(e as Error).message}\n\n${USAGE}`);
    return 2;
  }
  if (flags.help === true) {
    process.stdout.write(USAGE);
    return 0;
  }
  try {
    const root = resolve(flags.root ?? process.cwd());
    return sub === 'show' ? show(root, flags.json === true) : sync(sub, root, flags);
  } catch (e) {
    if (!(e instanceof Stop)) throw e;
    say(e.message);
    return 1;
  }
}
