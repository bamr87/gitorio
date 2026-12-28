# ADR-0009: The program is derived from the constitution, plus rules written by hand

**Status:** Proposed · **Date:** 2026-12-24 · **Deciders:** Amr, by merging · **Decided in:** the program-sync session

## Context

37 fleet repositories have a `docs/constitution.md`; one, this package, has a `.program/`. Amr's direction is that `.program/` be derived systematically from the constitution, take direct additions as well, and be the structured source of truth that every change, and the agents making them, are evaluated against.

Spec 04 meant history to supply the first program. Run over 43 repositories on 2026-12-24, its offline pass proposed the same rule for every one (`core/**` imports nothing external) after scanning no files. The constitutions hold 255 rules people already ratified.

## Options considered

- **A. Distill from history.** Finds regularities, not intent, and without a model it found nothing true. Kept as evidence for a rule, not as the source of one.
- **B. Replace the constitution with `.program/`.** One file, but people would ratify YAML, and 37 constitutions and their amendment logs would have to move.
- **C. Generate `.program/` wholly from the constitution.** Simple, but scopes and weights have no home in prose, and a hand-written rule would be erased by the next run.
- **D. Derive the words, keep everything else.** The constitution owns a derived rule's statement; people own its scope, weights and status, and may add rules of their own.

## Decision

**D.** Derived rules are marked in `provenance`, so the schema does not change. The commands propose and never write (INV-001). `gwtp program sync --check` in CI keeps the two in step at every merge.

## Consequences

- A constitution amendment and its `.program/` edit travel in one pull request.
- Derived rules start unenforced. About two in three name no path, so ratifying one means giving it a scope.
- The program becomes the operative text. A rule only in the constitution is not evaluated, and `--check` is what makes that visible.
- Inheritance between programs is not decided here.
