// Implements: docs/spec/01-core-memory.md §3 (the optional `check` of an assertion) and
// docs/adr/0010-rules-carry-their-check.md, against schemas/assertion.schema.json#/properties/check.
//
// A rule's `check` is the part of it a program can decide without a model. It is law, not code: it
// sits beside the statement in `.program/`, so a person ratifies what is enforced along with what
// is said. A judge handed a rule with no check has nothing to compare the change with, and abstains.

import { isNonEmpty, type NonEmptyReadonlyArray } from './brand.js';
import type { CanonicalObject } from './canonical.js';
import { requireEnum, requireRecord, requireStringArray } from './decode.js';
import { type PathGlob, parsePathGlob } from './paths.js';
import { fail, ok, type Parsed } from './result.js';

const SCHEMA = 'gwtp/assertion.schema.json#/properties/check';

export type CheckKind = 'forbidden-imports' | 'protected-paths' | 'schema-conformance';

export const CHECK_KINDS = [
  'forbidden-imports',
  'protected-paths',
  'schema-conformance',
] as const satisfies readonly CheckKind[];

/** `forge` — the GitHub/GitLab/… clients. `third-party` — any package that is not Node's own. */
export type ImportSet = 'forge' | 'third-party';

export const IMPORT_SETS = ['forge', 'third-party'] as const satisfies readonly ImportSet[];

/** Files in the rule's scope must not import any of these. At least one of the three is given. */
export interface ForbiddenImportsCheck {
  readonly kind: 'forbidden-imports';
  readonly sets?: NonEmptyReadonlyArray<ImportSet>;
  /** Package names: `vscode`, `@scope`, `@scope/name`. Each covers itself and everything under it. */
  readonly modules?: NonEmptyReadonlyArray<string>;
  /** Files of this repository, matched after a relative import is resolved. */
  readonly paths?: NonEmptyReadonlyArray<PathGlob>;
}

/** A change must not write to these paths. */
export interface ProtectedPathsCheck {
  readonly kind: 'protected-paths';
  readonly paths: NonEmptyReadonlyArray<PathGlob>;
}

/** New `.program/` files must decode against the schemas the engine ships. */
export interface SchemaConformanceCheck {
  readonly kind: 'schema-conformance';
}

export type RuleCheck = ForbiddenImportsCheck | ProtectedPathsCheck | SchemaConformanceCheck;

function globs(rec: Record<string, unknown>, at: string): Parsed<NonEmptyReadonlyArray<PathGlob>> {
  const raw = requireStringArray(rec, 'paths', at, 1);
  if (!raw.ok) return raw;
  const out: PathGlob[] = [];
  for (const [i, g] of raw.value.entries()) {
    const p = parsePathGlob(g, `${at}/paths/${i}`);
    if (!p.ok) return p;
    out.push(p.value);
  }
  return isNonEmpty(out)
    ? ok(out)
    : fail('missing-field', 'paths requires minItems 1', `${at}/paths`, SCHEMA);
}

function forbiddenImports(rec: Record<string, unknown>, at: string): Parsed<ForbiddenImportsCheck> {
  const out: { -readonly [K in keyof ForbiddenImportsCheck]: ForbiddenImportsCheck[K] } = {
    kind: 'forbidden-imports',
  };
  if (rec['sets'] !== undefined) {
    const raw = requireStringArray(rec, 'sets', at, 1);
    if (!raw.ok) return raw;
    const bad = raw.value.find((s) => !(IMPORT_SETS as readonly string[]).includes(s));
    if (bad !== undefined) {
      return fail(
        'invalid-enum',
        `sets takes ${IMPORT_SETS.join(' | ')}, not ${JSON.stringify(bad)}`,
        `${at}/sets`,
        SCHEMA
      );
    }
    if (isNonEmpty(raw.value)) out.sets = raw.value as unknown as NonEmptyReadonlyArray<ImportSet>;
  }
  if (rec['modules'] !== undefined) {
    const raw = requireStringArray(rec, 'modules', at, 1);
    if (!raw.ok) return raw;
    // A name that could never match an import would make the rule look checked and never fire.
    const bad = raw.value.find((m) => !/^(?![./])[^\s*?\\]+(?<!\/)$/.test(m));
    if (bad !== undefined) {
      return fail(
        'strictness',
        `modules takes package names such as \`vscode\` or \`@scope/name\`, not ${JSON.stringify(bad)}; a file of this repository goes in \`paths\``,
        `${at}/modules`,
        SCHEMA
      );
    }
    if (isNonEmpty(raw.value)) out.modules = raw.value;
  }
  if (rec['paths'] !== undefined) {
    const p = globs(rec, at);
    if (!p.ok) return p;
    out.paths = p.value;
  }
  if (out.sets === undefined && out.modules === undefined && out.paths === undefined) {
    return fail(
      'missing-field',
      'forbidden-imports needs at least one of sets, modules, paths',
      at,
      SCHEMA
    );
  }
  return ok(out);
}

const FIELDS: Readonly<Record<CheckKind, readonly string[]>> = {
  'forbidden-imports': ['kind', 'sets', 'modules', 'paths'],
  'protected-paths': ['kind', 'paths'],
  'schema-conformance': ['kind'],
};

export function decodeCheck(raw: unknown, at: string): Parsed<RuleCheck | undefined> {
  if (raw === undefined) return ok(undefined);
  const rec = requireRecord(raw, at);
  if (!rec.ok) return rec;
  const kind = requireEnum(rec.value, 'kind', CHECK_KINDS, at, SCHEMA);
  if (!kind.ok) return kind;
  const extra = Object.keys(rec.value).find((k) => !FIELDS[kind.value].includes(k));
  if (extra !== undefined)
    return fail(
      'strictness',
      `unknown field \`${extra}\` for \`${kind.value}\``,
      `${at}/${extra}`,
      SCHEMA
    );
  switch (kind.value) {
    case 'forbidden-imports':
      return forbiddenImports(rec.value, at);
    case 'protected-paths': {
      const paths = globs(rec.value, at);
      return paths.ok ? ok({ kind: 'protected-paths', paths: paths.value }) : paths;
    }
    case 'schema-conformance':
      return ok({ kind: 'schema-conformance' });
  }
}

export function encodeCheck(c: RuleCheck): CanonicalObject {
  switch (c.kind) {
    case 'forbidden-imports':
      return {
        kind: c.kind,
        sets: c.sets === undefined ? undefined : [...c.sets],
        modules: c.modules === undefined ? undefined : [...c.modules],
        paths: c.paths === undefined ? undefined : [...c.paths],
      };
    case 'protected-paths':
      return { kind: c.kind, paths: [...c.paths] };
    case 'schema-conformance':
      return { kind: c.kind };
  }
}

/** A copy holding the contract's fields and nothing else, so the seal cannot carry a stray one (ADR-0003). */
export function copyCheck(c: RuleCheck): RuleCheck {
  switch (c.kind) {
    case 'forbidden-imports':
      return {
        kind: c.kind,
        ...(c.sets === undefined ? {} : { sets: c.sets }),
        ...(c.modules === undefined ? {} : { modules: c.modules }),
        ...(c.paths === undefined ? {} : { paths: c.paths }),
      };
    case 'protected-paths':
      return { kind: c.kind, paths: c.paths };
    case 'schema-conformance':
      return { kind: c.kind };
  }
}
