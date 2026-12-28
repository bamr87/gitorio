// Implements: docs/spec/03-judge.md §1 (the judgment ladder — made RUNNABLE by SEED-03), §3
// (evidence assembly: the assertion + the scope-intersected hunks of a diff), §4 (the output
// contract) and §6 (the bar exam). The thin CLI shell over src/evidence (the assembler) and
// src/judge (the bench): this file parses flags, reads files, assembles the sealed bundle, runs
// the DETERMINISTIC rung, and renders. Every judgment is computed in src/judge; every seal is
// minted by src/core's sealEvidence().
//
// THREE FORMS:
//   gwtp judge <assertion-id> --diff <file|-> [--repo <dir>]
//       Assemble evidence for ONE assertion (spec 03 §1: one assertion, one diff, one invocation)
//       against a unified diff, and rule on it with the assertion's own `check` (ADR-0010). A rule
//       with no check, or one its check covers only in part, ABSTAINS and says so. `--question`
//       prints what is left as a typed question for JEV; `--answer` reads JEV's reply as advice.
//   gwtp judge --all --diff <file|->
//       The same, once per assertion in force or proposed: what this change does to the program.
//   gwtp judge bar-exam [--repo <dir>]
//       Read the settled case law in .program/precedents.yaml — "precedents moonlight as the bar
//       exam" (spec 03 §6) — and report. An EMPTY corpus is not a crash: the exam vacuously passes
//       (no settled ruling to contradict), while seating still requires a non-empty corpus.
//
// OFFLINE BY DEFAULT (task constraint / INV-005). No command path here makes a live model call.
// The LLM invariant judge (src/judge/model) and the Anthropic adapter (src/adapters/anthropic)
// are the plumbing for it, but seating a model judge is a ratified-PR act (spec 03 §6): this CLI
// never invokes one. `--repo` is a directory; nothing here names a forge or a provider SDK.
//
// READ-ONLY (INV-001/INV-002): this command reads `.program/` and a diff and writes nothing. A
// verdict is data printed to stdout; recording it as a ledger event is `gwtp ledger append`.

import { existsSync, readFileSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { parse as parseYaml } from 'yaml';

import {
  type Assertion,
  type ChangeRef,
  type ChangeSource,
  type ContextRing,
  type ContractError,
  type Parsed,
  type Precedent,
  type SealedEvidence,
  type Verdict,
  CONTEXT_RINGS,
  assertionView,
  committerTimeFromEpochMillis,
  decodeInvariantsFile,
  decodeManifest,
  decodePrecedentsFile,
  encodeVerdict,
  isViolation,
  ok,
  parseCommitSha,
  parseUnifiedDiff,
  rebaseHunks,
  sealEvidence,
  unwrap,
} from '../../core/index.js';
import { assembleEvidence, type AssembleRequest } from '../../evidence/index.js';
import {
  buildNexus,
  collectTreeSnapshot,
  indexNexus,
  nexusChangeSource,
  snapshotMap,
} from '../../nexus/index.js';
import {
  judgeRule,
  readAnswer,
  ruleQuestion,
  type RuleQuestion,
  type Ruling,
  type TypedAdvice,
} from '../../judge/index.js';
import { createGitExec } from '../../ledger/git.js';

// ---------------------------------------------------------------------------
// Output helpers (the same shape gwtp validate / gwtp ledger print)
// ---------------------------------------------------------------------------

function out(text: string): void {
  process.stdout.write(text.endsWith('\n') ? text : `${text}\n`);
}

function errOut(text: string): void {
  process.stderr.write(text.endsWith('\n') ? text : `${text}\n`);
}

function emitJson(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function displayPath(file: string): string {
  const rel = relative(process.cwd(), file);
  return rel === '' || rel.startsWith('..') || isAbsolute(rel) ? file : rel;
}

function formatContractError(e: ContractError): string {
  return `${e.code}${e.at === undefined || e.at === '' ? '' : ` at ${e.at}`}: ${e.message}`;
}

// ---------------------------------------------------------------------------
// Reading the program store
// ---------------------------------------------------------------------------

interface ProgramFiles {
  readonly assertions: readonly Assertion[];
  readonly charter: string;
}

type LoadResult =
  | { readonly ok: true; readonly value: ProgramFiles }
  | { readonly ok: false; readonly code: number; readonly message: string };

function loadProgram(repo: string): LoadResult {
  const programDir = join(repo, '.program');
  if (!existsSync(programDir) || !statSync(programDir).isDirectory()) {
    return {
      ok: false,
      code: 2,
      message: `no .program/ under ${displayPath(repo)} — pass --repo <dir> pointing at a program store`,
    };
  }
  const invariantsPath = join(programDir, 'invariants.yaml');
  if (!existsSync(invariantsPath)) {
    return {
      ok: false,
      code: 2,
      message: `no ${displayPath(invariantsPath)} — nothing to judge against`,
    };
  }
  let raw: unknown;
  try {
    raw = parseYaml(readFileSync(invariantsPath, 'utf8'));
  } catch (e) {
    return {
      ok: false,
      code: 1,
      message: `${displayPath(invariantsPath)} is not valid YAML: ${(e as Error).message}`,
    };
  }
  const decoded = decodeInvariantsFile(raw, '');
  if (!decoded.ok) {
    return {
      ok: false,
      code: 1,
      message:
        `${displayPath(invariantsPath)} did not decode:\n` +
        decoded.error.map((e) => `  ${formatContractError(e)}`).join('\n'),
    };
  }
  const charterPath = join(programDir, 'charter.md');
  const charter = existsSync(charterPath) ? readFileSync(charterPath, 'utf8') : '';
  return { ok: true, value: { assertions: decoded.value, charter } };
}

/** The bytes of `--diff` or `--answer`, from a file or stdin (`-`). */
function readInput(
  flag: string,
  source: string
): { ok: true; text: string } | { ok: false; code: number; message: string } {
  if (source === '-') {
    if (process.stdin.isTTY === true) {
      return {
        ok: false,
        code: 2,
        message: `nothing on stdin — pipe it in, or pass ${flag} <file>`,
      };
    }
    try {
      return { ok: true, text: readFileSync(0, 'utf8') };
    } catch (e) {
      return { ok: false, code: 1, message: `cannot read stdin: ${(e as Error).message}` };
    }
  }
  const file = resolve(source);
  if (!existsSync(file)) {
    return { ok: false, code: 2, message: `${flag} ${displayPath(file)} does not exist` };
  }
  try {
    return { ok: true, text: readFileSync(file, 'utf8') };
  } catch (e) {
    return {
      ok: false,
      code: 1,
      message: `cannot read ${displayPath(file)}: ${(e as Error).message}`,
    };
  }
}

// ---------------------------------------------------------------------------
// A placeholder ChangeRef (the sealed bundle carries none of it)
// ---------------------------------------------------------------------------

/**
 * `assembleEvidence` hands the `ChangeRef` to the `ChangeSource`; the sealed bundle itself carries
 * only {assertion, charter excerpt, hunks, ring, precedent} (src/core/evidence.ts), never a commit
 * or a committer time. The CLI judges a SUPPLIED diff rather than a git commit, so there is no real
 * ref — this placeholder satisfies the type and is invisible to the verdict and to `hunkHash`.
 */
const PLACEHOLDER_REF: ChangeRef = {
  commit: unwrap(parseCommitSha('0'.repeat(40))),
  committerTime: unwrap(committerTimeFromEpochMillis(0)),
};

// ---------------------------------------------------------------------------
// gwtp judge <assertion-id> --diff <file|->
// ---------------------------------------------------------------------------

const ASSERTION_OPTIONS = {
  help: { type: 'boolean', short: 'h' },
  all: { type: 'boolean' },
  diff: { type: 'string' },
  repo: { type: 'string' },
  relative: { type: 'boolean' },
  json: { type: 'boolean' },
  ring: { type: 'string' },
  question: { type: 'boolean' },
  answer: { type: 'string' },
} as const;

function assertionUsage(): string {
  return [
    'gwtp judge <assertion-id> — judge a diff against one rule, or --all of them (spec 03 §1, §3)',
    '',
    'Usage:',
    '  gwtp judge <assertion-id> --diff <file>    judge a unified diff against one assertion',
    '  gwtp judge --all --diff <file>             judge it against every rule in the program',
    '  git diff | gwtp judge --all --diff -       read the diff from stdin',
    '',
    'A rule is judged by its own `check` (ADR-0010). A rule with no check, or one its check covers',
    'only in part (`enforcement` hybrid or judgment), abstains and says so: never `aligned`.',
    "What is left can be put to JEV, the hub's typed questions. gwtp makes no model call itself:",
    '',
    '  gwtp judge INV-003 --diff x.diff --question | python3 -m tools.jev typed ask - > reply.json',
    '  gwtp judge INV-003 --diff x.diff --answer reply.json',
    '',
    'The answer is shown as advice. The verdict stays `abstain` until a judge is seated (spec 03 §6).',
    '',
    'Options:',
    '  --diff <file|->      the unified diff to judge; `-` reads stdin (required)',
    '  --all                every assertion except contested, amended and retired ones',
    '  --question           print the typed question for one assertion, and judge nothing',
    '  --answer <file|->    read a System One response to that question as advice',
    '  --repo <dir>         folder holding .program/ (default: cwd)',
    "  --relative           the diff's paths already start at that folder (`git diff --relative`);",
    '                       by default they start at the top of the repository, as git writes them',
    `  --ring <ring>        context ring to assemble at: ${CONTEXT_RINGS.join(' | ')}`,
    '                       (default: hunk). Wider rings perceive the worktree through the',
    "                       nexus (spec 05 §5) and grant `-`-free context hunks — spec 03 §3's",
    '                       "function bodies → file → nearest callers", made real. Context is',
    '                       read from the CURRENT worktree, which must be the tree the diff',
    '                       lands on (docs/spec/OPEN-QUESTIONS.md Q-67).',
    '  --json               machine-readable output',
    '  -h, --help           show this message',
    '',
    'Exit codes: 0 a verdict was produced (aligned | drift | abstain) · 1 processing error ·',
    '2 usage error. A `drift` verdict is a successful judgment, not an error.',
    '',
  ].join('\n');
}

function verdictJson(verdict: Verdict): Record<string, unknown> {
  const encoded = encodeVerdict(verdict);
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(encoded)) {
    if (v !== undefined) clean[k] = v;
  }
  return clean;
}

/** Where `repo` sits in its git repository (`a/b/`), or `''` at the top or outside git. */
async function repoPrefix(repo: string): Promise<string> {
  try {
    const r = await createGitExec({ cwd: repo })(['rev-parse', '--show-prefix'], {
      allowFailure: true,
    });
    return r.code === 0 ? r.stdout.replace(/\r?\n$/, '') : '';
  } catch {
    return ''; // no git here, so nothing can have put the program in a subfolder of a repository
  }
}

interface Judged {
  readonly assertion: Assertion;
  readonly sealed: SealedEvidence;
  readonly ruling: Ruling;
}

/**
 * Assemble the sealed bundle through the real chokepoint, then rule. `sealEvidence` audits for author
 * identity and accumulator state (compile-time via Blind<T>, runtime via assertBlind) before any
 * judge sees anything (ADR-0003). The ChangeSource returns the hunks; the assembler re-scopes them.
 *
 * At a wider ring the nexus supplies the ChangeSource that honors the parameter (spec 05 §5): the
 * granted context arrives as ` `-prefixed hunks a deterministic judge cannot cite an offence from.
 */
async function judgeOne(
  assertion: Assertion,
  charter: string,
  change: ChangeSource,
  ring: ContextRing
): Promise<Parsed<Judged>> {
  const req: AssembleRequest = {
    assertion: assertionView(assertion),
    charter,
    change,
    ref: PLACEHOLDER_REF,
    precedent: null,
    ring,
  };
  const sealed = await assembleEvidence(req, sealEvidence);
  if (!sealed.ok) return sealed;
  return ok({
    assertion,
    sealed: sealed.value,
    ruling: await judgeRule(assertion.enforcement, sealed.value),
  });
}

function adviceJson(a: TypedAdvice): Record<string, unknown> {
  return {
    mode: 'shadow',
    model: a.model,
    decision_id: a.decisionId,
    tokens: a.tokens,
    verdict: verdictJson(a.verdict),
  };
}

function judgedJson(
  { assertion, sealed, ruling }: Judged,
  advice: TypedAdvice | null
): Record<string, unknown> {
  return {
    assertion: {
      id: assertion.id,
      class: assertion.class,
      enforcement: assertion.enforcement,
      status: assertion.status,
      statement: assertion.statement,
      scope: [...assertion.scope],
      check: assertion.check?.kind ?? null,
    },
    scopedHunks: sealed.bundle.hunks.length,
    judge: ruling.judge === null ? null : { kind: ruling.judge.kind, id: ruling.judge.id },
    hunkHash: sealed.hunkHash,
    outcome: ruling.outcome,
    verdict: verdictJson(ruling.verdict),
    ...(advice === null ? {} : { advice: adviceJson(advice) }),
  };
}

function printVerdict(label: string, verdict: Verdict): void {
  out(
    `${label.padEnd(12)}${verdict.verdict}${isViolation(verdict) ? ` (${verdict.severity})` : ''}`
  );
  if (verdict.confidence !== undefined) out(`confidence  ${Number(verdict.confidence.toFixed(4))}`);
  if (isViolation(verdict)) {
    out(`evidence    ${verdict.evidence.map((c) => c.source).join(', ')}`);
    if (verdict.verdict === 'regression') out(`precedent   ${verdict.precedent}`);
  }
}

function printRationale(verdict: Verdict): void {
  const rationale =
    isViolation(verdict) || verdict.verdict === 'abstain' ? verdict.rationale : undefined;
  if (rationale === undefined || rationale.length === 0) return;
  out('');
  out('rationale');
  for (const line of rationale.split('\n')) out(`  ${line}`);
}

function printAll(judged: readonly Judged[], hunks: number, outside: number): void {
  const n = (f: (j: Judged) => boolean): number => judged.filter(f).length;
  const broken = n((j) => isViolation(j.ruling.verdict));
  const kept = n((j) => j.ruling.verdict.verdict === 'aligned');
  const open = n((j) => j.ruling.outcome === 'open');
  const untouched = n((j) => j.ruling.outcome === 'untouched');
  out(
    `${judged.length} rule(s), ${hunks} hunk(s): ${broken} broken, ${kept} kept, ${open} undecided, ${untouched} not touched`
  );
  if (outside > 0) out(`${outside} hunk(s) are outside the program's folder and were not judged`);
  for (const { assertion, ruling } of judged) {
    const v = ruling.verdict;
    if (ruling.outcome === 'untouched') continue;
    const word = isViolation(v) ? 'broken' : v.verdict === 'aligned' ? 'kept' : 'undecided';
    const where = isViolation(v)
      ? `  ${v.severity}  ${v.evidence.map((c) => c.source).join(', ')}`
      : '';
    out(
      `  ${word.padEnd(9)}  ${assertion.id}${assertion.status === 'ratified' ? '' : ` (${assertion.status})`}${where}`
    );
    out(`             ${assertion.statement}`);
    if (v.verdict === 'abstain' && v.rationale !== undefined) out(`             ${v.rationale}`);
  }
}

async function runJudgeAssertion(argv: readonly string[]): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...argv],
      options: ASSERTION_OPTIONS,
      allowPositionals: true,
      strict: true,
    });
  } catch (e) {
    errOut(`gwtp judge: ${(e as Error).message}\n\n${assertionUsage()}`);
    return 2;
  }
  const { values, positionals } = parsed;
  if (values.help === true) {
    out(assertionUsage());
    return 0;
  }

  const json = values.json === true;
  const all = values.all === true;

  if (positionals.length === 0 && !all) {
    errOut(`gwtp judge: missing <assertion-id>\n\n${assertionUsage()}`);
    return 2;
  }
  if (positionals.length > 1) {
    errOut(
      `gwtp judge: one assertion per invocation (spec 03 §1); got ${positionals
        .map((p) => `\`${p}\``)
        .join(', ')}`
    );
    return 2;
  }
  if (all && (positionals.length > 0 || values.question === true || values.answer !== undefined)) {
    errOut(
      'gwtp judge: --all takes no assertion id, --question or --answer: a typed question is about one rule'
    );
    return 2;
  }
  if (values.question === true && values.answer !== undefined) {
    errOut(
      'gwtp judge: --question prints the question and --answer reads its answer: use one at a time'
    );
    return 2;
  }

  if (values.diff === undefined) {
    errOut(`gwtp judge: --diff <file|-> is required\n\n${assertionUsage()}`);
    return 2;
  }
  if (values.diff === '-' && values.answer === '-') {
    errOut('gwtp judge: --diff and --answer cannot both read stdin');
    return 2;
  }

  // Usage validation before any input is consumed: a bad --ring must not eat stdin first.
  const ringRaw = values.ring ?? 'hunk';
  if (!(CONTEXT_RINGS as readonly string[]).includes(ringRaw)) {
    errOut(`gwtp judge: --ring must be one of ${CONTEXT_RINGS.join(' | ')}, got \`${ringRaw}\``);
    return 2;
  }
  const ring = ringRaw as ContextRing;

  const repo = resolve(values.repo ?? process.cwd());
  const program = loadProgram(repo);
  if (!program.ok) {
    errOut(`gwtp judge: ${program.message}`);
    return program.code;
  }

  // A contested rule is muted while a person decides it, and an amended or retired one is history
  // (spec 01 §4.2). A proposed one is judged and labelled, so its effect is seen before it is law.
  const chosen = program.value.assertions.filter((a) =>
    all ? a.status === 'ratified' || a.status === 'inferred' : String(a.id) === positionals[0]
  );
  if (!all && chosen.length === 0) {
    const available = program.value.assertions.map((a) => a.id).join(', ');
    errOut(
      `gwtp judge: no assertion \`${positionals[0]}\` in ${displayPath(join(repo, '.program', 'invariants.yaml'))}` +
        (available.length > 0 ? ` (available: ${available})` : '')
    );
    return 2;
  }

  const diffRead = readInput('--diff', values.diff);
  if (!diffRead.ok) {
    errOut(`gwtp judge: ${diffRead.message}`);
    return diffRead.code;
  }
  const allHunks = parseUnifiedDiff(diffRead.text);
  const parsedHunks = rebaseHunks(allHunks, values.relative === true ? '' : await repoPrefix(repo));
  const outside = allHunks.length - parsedHunks.length;

  const change: ChangeSource =
    ring === 'hunk'
      ? { hunksIntersecting: async () => parsedHunks }
      : (() => {
          const snapshot = collectTreeSnapshot(repo);
          const ix = indexNexus(buildNexus(snapshot));
          return nexusChangeSource(ix, snapshotMap(snapshot), parsedHunks);
        })();
  const judged: Judged[] = [];
  for (const a of chosen) {
    const j = await judgeOne(a, program.value.charter, change, ring);
    if (!j.ok) {
      errOut(
        `gwtp judge: could not assemble evidence for ${a.id}: ${formatContractError(j.error)}`
      );
      return 1;
    }
    judged.push(j.value);
  }
  const diff = { hunks: allHunks.length, outsideProgram: outside, ring };

  if (all) {
    if (json)
      emitJson({
        command: 'judge',
        repo,
        diff,
        rulings: judged.map((j) => judgedJson(j, null)),
        ok: true,
      });
    else printAll(judged, allHunks.length, outside);
    return 0;
  }

  const one = judged[0] as Judged;
  const { assertion, sealed, ruling } = one;
  let advice: TypedAdvice | null = null;
  if (values.question === true || values.answer !== undefined) {
    const question: Parsed<RuleQuestion> = ruleQuestion(sealed);
    if (!question.ok) {
      errOut(`gwtp judge: ${question.error.message}`);
      return 1;
    }
    if (values.answer === undefined) {
      emitJson(question.value.request);
      return 0;
    }
    const reply = readInput('--answer', values.answer);
    if (!reply.ok) {
      errOut(`gwtp judge: ${reply.message}`);
      return reply.code;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(reply.text);
    } catch (e) {
      errOut(`gwtp judge: --answer is not JSON: ${(e as Error).message}`);
      return 1;
    }
    const read = readAnswer(question.value, sealed, raw);
    if (!read.ok) {
      errOut(`gwtp judge: the answer cannot be used: ${formatContractError(read.error)}`);
      return 1;
    }
    advice = read.value;
  }

  if (json) {
    emitJson({
      command: 'judge',
      repo,
      diff: { ...diff, scopedHunks: sealed.bundle.hunks.length },
      ...judgedJson(one, advice),
      ok: true,
    });
    return 0;
  }

  out(
    `assertion   ${assertion.id}  (class: ${assertion.class}, enforcement: ${assertion.enforcement}, status: ${assertion.status})`
  );
  out(`statement   ${assertion.statement}`);
  out(`scope       ${assertion.scope.join(', ')}`);
  out(`check       ${assertion.check?.kind ?? 'none'}`);
  out(
    `diff        ${allHunks.length} hunk(s) parsed, ${sealed.bundle.hunks.length} in scope (ring: ${ring})` +
      (outside > 0 ? `, ${outside} outside the program's folder` : '')
  );
  out(
    `judge       ${ruling.judge === null ? '(none sat)' : `${ruling.judge.kind}:${ruling.judge.id}`}`
  );
  out('');
  printVerdict('verdict', ruling.verdict);
  printRationale(ruling.verdict);
  if (advice !== null) {
    out('');
    printVerdict('advice', advice.verdict);
    out(
      `from        ${advice.model}` +
        (advice.tokens === null
          ? ''
          : `, ${advice.tokens.input} tokens in and ${advice.tokens.output} out`) +
        (advice.decisionId === null ? '' : `, JEV decision ${advice.decisionId}`)
    );
    out('            Advice only: the verdict above stands, and nothing acts on this.');
  }
  return 0;
}

// ---------------------------------------------------------------------------
// gwtp judge bar-exam
// ---------------------------------------------------------------------------

const BAR_EXAM_OPTIONS = {
  help: { type: 'boolean', short: 'h' },
  repo: { type: 'string' },
  json: { type: 'boolean' },
} as const;

function barExamUsage(): string {
  return [
    'gwtp judge bar-exam — replay the settled case law against a candidate judge (spec 03 §6)',
    '',
    'Usage:',
    '  gwtp judge bar-exam [--repo <dir>]',
    '',
    '"Precedents moonlight as the bar exam" (spec 03 §6): .program/precedents.yaml is the corpus a',
    'candidate judge must re-decide before it may sit. This command reads and validates that corpus',
    'and reports its readiness. An EMPTY corpus is not a crash — the exam vacuously passes (there is',
    'no settled ruling to contradict), while seating any judge still requires a non-empty corpus.',
    '',
    'Options:',
    '  --repo <dir>         repository holding .program/ (default: cwd)',
    '  --json               machine-readable output',
    '  -h, --help           show this message',
    '',
    'Exit codes: 0 corpus read (empty → vacuous pass) · 1 corpus malformed · 2 usage error.',
    '',
  ].join('\n');
}

interface SeatedJudgeInfo {
  readonly id: string;
  readonly model: string;
}

function loadSeatedJudges(repo: string): {
  judges: readonly SeatedJudgeInfo[];
  note: string | null;
} {
  const manifestPath = join(repo, '.program', 'manifest.yaml');
  if (!existsSync(manifestPath)) return { judges: [], note: 'no .program/manifest.yaml' };
  try {
    const decoded = decodeManifest(parseYaml(readFileSync(manifestPath, 'utf8')), '');
    if (!decoded.ok) {
      return {
        judges: [],
        note: `manifest.yaml did not decode: ${decoded.error.map(formatContractError).join('; ')}`,
      };
    }
    return {
      judges: decoded.value.judges.map((j) => ({ id: String(j.id), model: j.model })),
      note: null,
    };
  } catch (e) {
    return { judges: [], note: `manifest.yaml unreadable: ${(e as Error).message}` };
  }
}

async function runBarExam(argv: readonly string[]): Promise<number> {
  let values: { help?: boolean | undefined; repo?: string | undefined; json?: boolean | undefined };
  try {
    ({ values } = parseArgs({
      args: [...argv],
      options: BAR_EXAM_OPTIONS,
      allowPositionals: false,
      strict: true,
    }));
  } catch (e) {
    errOut(`gwtp judge bar-exam: ${(e as Error).message}\n\n${barExamUsage()}`);
    return 2;
  }
  if (values.help === true) {
    out(barExamUsage());
    return 0;
  }

  const json = values.json === true;
  const repo = resolve(values.repo ?? process.cwd());

  const programDir = join(repo, '.program');
  if (!existsSync(programDir) || !statSync(programDir).isDirectory()) {
    errOut(`gwtp judge bar-exam: no .program/ under ${displayPath(repo)}`);
    return 2;
  }
  const precedentsPath = join(programDir, 'precedents.yaml');
  if (!existsSync(precedentsPath)) {
    errOut(
      `gwtp judge bar-exam: no ${displayPath(precedentsPath)} — the bar-exam corpus is spec 01 §2 case law`
    );
    return 2;
  }

  let raw: unknown;
  try {
    raw = parseYaml(readFileSync(precedentsPath, 'utf8'));
  } catch (e) {
    errOut(
      `gwtp judge bar-exam: ${displayPath(precedentsPath)} is not valid YAML: ${(e as Error).message}`
    );
    return 1;
  }
  const decoded = decodePrecedentsFile(raw, '');
  if (!decoded.ok) {
    errOut(
      `gwtp judge bar-exam: ${displayPath(precedentsPath)} did not decode:\n` +
        decoded.error.map((e) => `  ${formatContractError(e)}`).join('\n')
    );
    return 1;
  }

  const corpus: readonly Precedent[] = decoded.value;
  const killed = corpus.filter((p) => p.ruling === 'killed').length;
  const affirmed = corpus.filter((p) => p.ruling === 'affirmed').length;
  const coincidence = corpus.filter((p) => p.ruling === 'coincidence').length;
  const seating = loadSeatedJudges(repo);
  const vacuousPass = corpus.length === 0;

  // spec 03 §6: seating a judge requires re-deciding a NON-EMPTY corpus and matching every ruling
  // — a run that examined nothing "has not passed, it has failed to look" (src/judge/bar_exam.ts
  // runBarExam: `seatingAllowed = corpus.length > 0 && failed === 0`). So an empty corpus is a
  // vacuous PASS of the exam and simultaneously blocks seating for want of anything to examine.
  const seatingAllowed = corpus.length > 0;

  if (json) {
    emitJson({
      command: 'bar-exam',
      repo,
      corpus: {
        path: displayPath(precedentsPath),
        settledCases: corpus.length,
        killed,
        affirmed,
        coincidence,
      },
      seatedJudges: seating.judges,
      ...(seating.note === null ? {} : { manifestNote: seating.note }),
      vacuousPass,
      seatingAllowed,
      note: vacuousPass
        ? 'the bar-exam corpus is empty; the exam vacuously passes (no settled ruling to contradict), ' +
          'but seating a judge requires a non-empty corpus (spec 03 §6)'
        : 'replaying these settled cases against a candidate judge requires per-case sealed evidence ' +
          'and the ruling each was settled at (a Precedent record carries neither a Verdict nor a ' +
          'severity, spec 03 §6); seating remains gated on the ratification flow (INV-001)',
      ok: true,
    });
    return 0;
  }

  out(`bar-exam corpus   ${displayPath(precedentsPath)}`);
  out(
    `settled cases     ${corpus.length}` +
      (corpus.length === 0
        ? ''
        : ` (killed ${killed}, affirmed ${affirmed}, coincidence ${coincidence})`)
  );
  out(
    `seated judges     ${seating.judges.length === 0 ? 'none' : seating.judges.map((j) => `${j.id} (${j.model})`).join(', ')}` +
      (seating.note === null ? '' : ` — ${seating.note}`)
  );
  out('');
  if (vacuousPass) {
    out('PASS  the bar-exam corpus is empty: the exam vacuously passes.');
    out(
      '      No settled ruling exists to contradict, so any candidate trivially matches. Seating a ' +
        'judge still requires a NON-EMPTY corpus (spec 03 §6): a run that examined nothing has not ' +
        'passed, it has failed to look. .program/precedents.yaml accrues case law as disputes settle.'
    );
  } else {
    out(`${corpus.length} settled case(s) form the bar-exam corpus.`);
    out(
      'Replaying them against a candidate judge requires per-case sealed evidence and the ruling ' +
        'each was settled at — a Precedent record carries neither a Verdict nor a severity (spec 03 ' +
        '§6). Seating a passing judge is a ratified PR that adds it to .program/manifest.yaml ' +
        '(INV-001); src/judge/bar_exam.ts runBarExam/proposeSeating produce that gated proposal.'
    );
  }
  return 0;
}

// ---------------------------------------------------------------------------
// The command
// ---------------------------------------------------------------------------

function usage(): string {
  return [
    'gwtp judge — run the judgment ladder against a change; bar-exam a candidate judge (spec 03)',
    '',
    'Usage:',
    '  gwtp judge <assertion-id> --diff <file|-> [--question | --answer <file|->] [--repo <dir>] [--json]',
    '  gwtp judge --all --diff <file|-> [--repo <dir>] [--json]',
    '  gwtp judge bar-exam [--repo <dir>] [--json]',
    '',
    'Forms:',
    "  <assertion-id> --diff …   judge a unified diff against ONE rule, with the rule's own check",
    '                            (ADR-0010). What a check cannot settle abstains; --question prints it',
    '                            as a typed question for JEV and --answer reads the reply as advice.',
    '  --all --diff …            the same for every rule in the program.',
    '  bar-exam                  read .program/precedents.yaml (the bar-exam corpus, spec 03 §6) and',
    '                            report; an empty corpus vacuously passes rather than crashing.',
    '',
    'Offline by default: no command here makes a live model call. Seating a model judge is a',
    'ratified-PR act (spec 03 §6). This command reads .program/ and a diff and writes nothing',
    '(INV-001/INV-002).',
    '',
    "Run `gwtp judge <form> --help` for a form's own options.",
    '',
    'Exit codes: 0 success · 1 processing error · 2 usage error.',
    '',
  ].join('\n');
}

export async function run(argv: readonly string[]): Promise<number> {
  const first = argv[0];

  if (first === '--help' || first === '-h') {
    out(usage());
    return 0;
  }
  if (first === undefined) {
    errOut(usage());
    return 2;
  }
  if (first === 'bar-exam') {
    return runBarExam(argv.slice(1));
  }
  // Anything else is the <assertion-id> form (the id is the first positional; flags may precede it).
  return runJudgeAssertion(argv);
}
