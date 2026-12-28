// Implements: docs/spec/07-program-sync.md §3–§4 — comparing the constitution's rules with the
// program's assertions, and writing the difference as an edit to `invariants.yaml`.
//
// Two kinds of assertion share the file, told apart by `provenance`:
//   derived — carries `constitution:<path>#<mark>`. The constitution owns its `statement`; people
//             own everything else (scope, class, weights, status), and a sync never touches it.
//   manual  — carries no such entry. A sync never touches it at all.
//
// PURE: it returns text. Applying it is a person's act (INV-001), so nothing here can write.

import type { Assertion } from '../core/assertion.js';
import { fail, ok, type Parsed } from '../core/result.js';
import { replaceAssertionField } from '../ledger/firing.js';

import {
  constitutionRef,
  markOf,
  type Constitution,
  type ConstitutionRule,
} from './constitution.js';

export type SyncEntry =
  /** In the constitution, not in the program. */
  | {
      readonly kind: 'added';
      readonly id: string;
      readonly rule: ConstitutionRule;
      readonly scope: readonly string[];
    }
  /** Same rule, new wording: the id, scope and weights stay. */
  | {
      readonly kind: 'reworded';
      readonly assertion: Assertion;
      readonly rule: ConstitutionRule;
      readonly oldMark: string;
    }
  /** Its rule left the constitution: an INV-* retires, a CAND-* (never law) is dropped. */
  | { readonly kind: 'removed'; readonly assertion: Assertion }
  /** Still a rule in the constitution, but retired or amended in the program. A person decides. */
  | { readonly kind: 'conflict'; readonly assertion: Assertion; readonly rule: ConstitutionRule }
  | { readonly kind: 'unchanged'; readonly assertion: Assertion };

export interface SyncPlan {
  readonly entries: readonly SyncEntry[];
  readonly manual: readonly Assertion[];
  /** True when the program says what the constitution says. */
  readonly inSync: boolean;
}

/** The constitution mark an assertion was derived from, or `null` when it was written by hand. */
export function derivedMark(a: Assertion): string | null {
  for (const ref of a.provenance) {
    const mark = markOf(ref);
    if (mark !== null) return mark;
  }
  return null;
}

/** Below this share of common words, a changed rule counts as a different rule. */
const SAME_RULE = 0.5;

function words(s: string): ReadonlySet<string> {
  return new Set(s.toLowerCase().match(/[a-z0-9_./-]{2,}/g) ?? []);
}

/** Dice coefficient over words: 1 = same words, 0 = none shared. */
export function similarity(a: string, b: string): number {
  const x = words(a);
  const y = words(b);
  if (x.size + y.size === 0) return 0;
  let both = 0;
  for (const w of x) if (y.has(w)) both += 1;
  return (2 * both) / (x.size + y.size);
}

/**
 * The paths a rule governs, when it names any: each `code span` that is a tracked file, or a
 * folder holding one. Empty when it names none, and then a reviewer has to say.
 */
export function scopeFromText(statement: string, tree: readonly string[]): readonly string[] {
  const files = new Set(tree);
  const out: string[] = [];
  for (const m of statement.matchAll(/`([^`\s]+)`/g)) {
    const path = (m[1] as string).replace(/^\.\//, '').replace(/\/+$/, '');
    if (path === '' || /[*?[\]{}]/.test(path)) continue;
    const glob = files.has(path)
      ? path
      : tree.some((f) => f.startsWith(`${path}/`))
        ? `${path}/**`
        : null;
    if (glob !== null && !out.includes(glob)) out.push(glob);
  }
  return out;
}

function nextNumber(current: readonly Assertion[]): number {
  return Math.max(0, ...current.map((a) => Number(/(\d+)$/.exec(a.id)?.[1] ?? 0))) + 1;
}

const isTerminal = (a: Assertion): boolean => a.status === 'retired' || a.status === 'amended';

export function planSync(
  constitution: Constitution,
  current: readonly Assertion[],
  tree: readonly string[]
): SyncPlan {
  const byMark = new Map<string, Assertion>();
  const manual: Assertion[] = [];
  for (const a of current) {
    const mark = derivedMark(a);
    if (mark === null) manual.push(a);
    else byMark.set(mark, a);
  }

  const entries: SyncEntry[] = [];
  const unmatched: ConstitutionRule[] = [];
  const claimed = new Set<Assertion>();
  for (const rule of constitution.rules) {
    const a = byMark.get(rule.mark);
    if (a === undefined) {
      unmatched.push(rule);
      continue;
    }
    claimed.add(a);
    entries.push(
      isTerminal(a) ? { kind: 'conflict', assertion: a, rule } : { kind: 'unchanged', assertion: a }
    );
  }

  // Pair what is left by likeness, best match first, so two rules edited in one go do not swap.
  const orphans = [...byMark.values()].filter((a) => !claimed.has(a) && !isTerminal(a));
  const pairs = unmatched
    .flatMap((rule) =>
      orphans.map((a) => ({ rule, a, score: similarity(rule.statement, a.statement) }))
    )
    .filter((p) => p.score >= SAME_RULE)
    .sort((p, q) => q.score - p.score || p.rule.line - q.rule.line);
  const paired = new Set<ConstitutionRule>();
  for (const { rule, a } of pairs) {
    if (paired.has(rule) || claimed.has(a)) continue;
    paired.add(rule);
    claimed.add(a);
    entries.push({ kind: 'reworded', assertion: a, rule, oldMark: derivedMark(a) as string });
  }
  for (const a of orphans) if (!claimed.has(a)) entries.push({ kind: 'removed', assertion: a });

  let n = nextNumber(current);
  for (const rule of unmatched) {
    if (paired.has(rule)) continue;
    const id = `CAND-${String(n).padStart(3, '0')}`;
    n += 1;
    entries.push({ kind: 'added', id, rule, scope: scopeFromText(rule.statement, tree) });
  }

  return { entries, manual, inSync: entries.every((e) => e.kind === 'unchanged') };
}

// ---------------------------------------------------------------------------
// Writing the edit
// ---------------------------------------------------------------------------

const quoted = (s: string): string => JSON.stringify(s);

/** A new derived assertion. `inferred`, so it is not enforced until a person ratifies it. */
export function renderAdded(e: Extract<SyncEntry, { kind: 'added' }>, path: string): string {
  const provenance = [
    constitutionRef(path, e.rule.mark),
    ...(e.rule.sourceNote === null ? [] : [e.rule.sourceNote]),
  ];
  return [
    `- id: ${e.id}`,
    `  statement: ${quoted(e.rule.statement)}`,
    '  class: convention',
    ...(e.scope.length > 0
      ? [`  scope: [${e.scope.map(quoted).join(', ')}]`]
      : ['  scope: ["**"]            # REVIEW: the rule names no path in this repository']),
    '  enforcement: judgment',
    '  precision: 0.5',
    '  budget: 3.0',
    '  half_life: 90d',
    '  status: inferred',
    `  provenance: [${provenance.map(quoted).join(', ')}]`,
    '',
  ].join('\n');
}

/** `[start, end)` lines of one `- id:` block; comments above the next item belong to that item. */
function blockOf(lines: readonly string[], id: string): Parsed<readonly [number, number]> {
  const starts = lines.flatMap((l, i) => (/^-\s+id:\s*([^\s#]+)/.exec(l)?.[1] === id ? [i] : []));
  if (starts.length !== 1)
    return fail(
      'strictness',
      `expected one \`- id: ${id}\` entry, found ${starts.length}`,
      `/${id}`
    );
  const start = starts[0] as number;
  let end = start + 1;
  while (end < lines.length && !/^-\s/.test(lines[end] as string)) end += 1;
  while (end > start + 1 && /^(#.*|\s*)$/.test(lines[end - 1] as string)) end -= 1;
  return ok([start, end]);
}

function reword(
  yaml: string,
  e: Extract<SyncEntry, { kind: 'reworded' }>,
  path: string
): Parsed<string> {
  const id = e.assertion.id;
  const lines = yaml.split('\n');
  const block = blockOf(lines, id);
  if (!block.ok) return block;
  const [start, end] = block.value;
  let statements = 0;
  let marks = 0;
  for (let i = start; i < end; i += 1) {
    const line = lines[i] as string;
    const m = /^(\s+statement:\s*)"(?:[^"\\]|\\.)*"(\s*(?:#.*)?)$/.exec(line);
    if (m !== null) {
      lines[i] = `${m[1]}${quoted(e.rule.statement)}${m[2]}`;
      statements += 1;
    } else if (line.includes(`#${e.oldMark}`)) {
      const ref = e.assertion.provenance.find((p) => markOf(p) === e.oldMark) as string;
      lines[i] = line.replace(ref, constitutionRef(path, e.rule.mark));
      marks += 1;
    }
  }
  if (statements !== 1 || marks !== 1) {
    return fail(
      'strictness',
      `${id} is not laid out as \`gwtp program sync\` writes it (one quoted \`statement:\` line and one ${e.oldMark} mark), so edit it by hand`,
      `/${id}`
    );
  }
  return ok(lines.join('\n'));
}

/** `invariants.yaml` with the plan applied. Text outside the entries it names is left as it is. */
export function applySync(yaml: string, plan: SyncPlan, path: string): Parsed<string> {
  let text = yaml;
  for (const e of plan.entries) {
    if (e.kind === 'reworded') {
      const next = reword(text, e, path);
      if (!next.ok) return next;
      text = next.value;
    } else if (e.kind === 'removed' && e.assertion.status === 'inferred') {
      const lines = text.split('\n');
      const block = blockOf(lines, e.assertion.id);
      if (!block.ok) return block;
      lines.splice(block.value[0], block.value[1] - block.value[0]);
      text = lines.join('\n');
    } else if (e.kind === 'removed') {
      const next = replaceAssertionField(text, e.assertion.id, 'status', 'retired');
      if (!next.ok) return next;
      text = next.value;
    }
  }
  const added = plan.entries.filter((e) => e.kind === 'added').map((e) => renderAdded(e, path));
  if (added.length > 0) {
    // `[]` and `- id:` cannot share a document, so an empty program loses the token.
    text = text.replace(/^\[\][ \t]*$/m, '').replace(/\s*$/, '');
    text = `${text === '' ? '' : `${text}\n`}${added.join('')}`;
  } else if (!/^-\s/m.test(text) && !/^\[\]/m.test(text)) {
    text = `${text.replace(/\s*$/, '')}\n[]\n`.replace(/^\n/, '');
  }
  return ok(text);
}

// ---------------------------------------------------------------------------
// The charter: the constitution's missions, in a span of their own
// ---------------------------------------------------------------------------

const CHARTER_SPAN = /<!-- constitution:start [^>]*-->\n[\s\S]*?<!-- constitution:end -->/;

/** The mission between markers. Prose a person adds outside them is kept. */
export function charterSpan(c: Constitution): string {
  return `<!-- constitution:start ${c.path}#${c.missionMark} · change it there, not here -->\n\n${c.mission}\n\n<!-- constitution:end -->`;
}

/** The charter with its span refreshed; one written wholly by hand has no span and is kept. */
export function syncCharter(charter: string, c: Constitution): string {
  return CHARTER_SPAN.test(charter) ? charter.replace(CHARTER_SPAN, () => charterSpan(c)) : charter;
}
