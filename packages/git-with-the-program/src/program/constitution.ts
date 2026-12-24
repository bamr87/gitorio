// Implements: docs/spec/07-program-sync.md §2 — reading a repository's constitution
// (`docs/constitution.md`, the prose people ratify) into the rules `.program/` is derived from.
//
// PURE: text in, records out. No filesystem, no git, no clock. It reads exactly two sections —
// Missions and Invariants, the shape the fleet's governance kit seeds — and refuses a document
// that has no Invariants section. Guessing which sentences of a constitution are law is a
// judgment, and judgment about law is a person's (INV-001).

import { createHash } from 'node:crypto';

import { fail, ok, type Parsed } from '../core/result.js';

export interface ConstitutionRule {
  /** The rule as plain text: links reduced to their words, the trailing source note removed. */
  readonly statement: string;
  /** What the constitution says the rule came from (`_(AGENTS.md)_`), or `null`. */
  readonly sourceNote: string | null;
  /** 1-based line of the bullet, for messages. */
  readonly line: number;
  /** Identifies this wording. Reword the rule and the mark changes; its assertion id does not. */
  readonly mark: string;
}

export interface Constitution {
  readonly path: string;
  /** The Missions section's Markdown, verbatim; empty when there is none. */
  readonly mission: string;
  readonly missionMark: string;
  readonly rules: readonly ConstitutionRule[];
}

/** Shortest statement the assertion schema accepts (schemas/assertion.schema.json). */
const MIN_STATEMENT = 8;
const HEADING = /^##\s+(?:\d+\.\s+)?(.+?)\s*$/;
const BULLET = /^[-*]\s+(.*)$/;
const SOURCE_NOTE = /\s*_\(((?:[^()]|\([^()]*\))+)\)_\.?\s*$/;

/** A `provenance` entry with this prefix makes an assertion a derived one (spec 07 §3). */
export const CONSTITUTION_PREFIX = 'constitution:';

export function constitutionRef(path: string, mark: string): string {
  return `${CONSTITUTION_PREFIX}${path}#${mark}`;
}

/** The mark inside a `constitution:<path>#<mark>` entry, or `null` when it is not one. */
export function markOf(ref: string): string | null {
  if (!ref.startsWith(CONSTITUTION_PREFIX)) return null;
  const at = ref.lastIndexOf('#');
  return at === -1 ? null : ref.slice(at + 1);
}

function markFor(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 12);
}

function withoutLinks(s: string): string {
  return s.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');
}

/** Blanks HTML comments and fenced code, keeping every line so line numbers stay true. */
function visibleLines(markdown: string): string[] {
  const noComments = markdown.replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, ''));
  let fence: string | null = null;
  return noComments.split(/\r?\n/).map((line) => {
    const m = /^\s*(```+|~~~+)/.exec(line);
    if (fence !== null) {
      if (m !== null && (m[1] as string).startsWith(fence)) fence = null;
      return '';
    }
    if (m !== null) {
      fence = m[1] as string;
      return '';
    }
    return line;
  });
}

export function parseConstitution(markdown: string, path: string): Parsed<Constitution> {
  const lines = visibleLines(markdown);
  const mission: string[] = [];
  const bullets: { text: string; line: number }[] = [];
  let section: 'mission' | 'invariants' | null = null;
  let sawInvariants = false;
  let open = false;

  lines.forEach((line, i) => {
    const heading = HEADING.exec(line);
    if (heading !== null) {
      const title = (heading[1] as string).toLowerCase();
      section = /^missions?\b/.test(title)
        ? 'mission'
        : /^invariants\b/.test(title)
          ? 'invariants'
          : null;
      if (section === 'invariants') sawInvariants = true;
      open = false;
      return;
    }
    if (section === 'mission') mission.push(line);
    if (section !== 'invariants') return;
    const bullet = BULLET.exec(line);
    if (bullet !== null) {
      bullets.push({ text: bullet[1] as string, line: i + 1 });
      open = true;
    } else if (open && /^\s{2,}\S/.test(line)) {
      const last = bullets[bullets.length - 1] as { text: string };
      last.text += ` ${line.trim()}`;
    } else {
      // A blank line or a new paragraph ends the bullet; prose between rules is not a rule.
      open = false;
    }
  });

  if (!sawInvariants) {
    return fail(
      'missing-field',
      `${path} has no "Invariants" section, so there is nothing to derive. Add one that lists each rule as a bullet`,
      path
    );
  }

  const rules: ConstitutionRule[] = [];
  const seen = new Set<string>();
  for (const b of bullets) {
    const text = withoutLinks(b.text).replace(/\s+/g, ' ').trim();
    const note = SOURCE_NOTE.exec(text);
    const statement = (note === null ? text : text.slice(0, note.index)).trim();
    if (statement.length < MIN_STATEMENT) {
      return fail(
        'wrong-type',
        `the rule on line ${b.line} of ${path} is too short to be one: ${JSON.stringify(statement)}`,
        path
      );
    }
    const mark = markFor(statement);
    if (seen.has(mark)) continue; // the same rule twice is one rule
    seen.add(mark);
    rules.push({
      statement,
      sourceNote: note === null ? null : (note[1] as string).trim(),
      line: b.line,
      mark,
    });
  }

  const missionText = mission.join('\n').trim();
  return ok({ path, mission: missionText, missionMark: markFor(missionText), rules });
}
