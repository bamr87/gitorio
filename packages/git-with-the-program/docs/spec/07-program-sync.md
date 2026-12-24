# Spec 07 — Keeping the Program in Step with the Constitution

Status: Implemented (v0) for §1–§5; designed only for §6–§7 · Decision: [ADR-0009](../adr/0009-program-derived-from-constitution.md) · Code: `src/program/**`, `src/cli/commands/program.ts`

## 1. Two documents, one direction

| | **Constitution** | **Program** |
|---|---|---|
| Location | `docs/constitution.md` | `.program/` |
| Form | Prose people read and ratify | Structured rules changes are judged against |
| Answers | What must hold, and why | Which paths, how strictly, checked how |
| Source of truth for | The words of a derived rule | Every evaluation of a change |

Rules flow one way, from the constitution to the program. A person can also write a rule straight into the program, and it has the same force. Nothing reads the constitution at judging time: a rule that is not in `.program/` is not evaluated.

## 2. What is read

`gwtp program` reads two sections of the constitution, matched by heading with or without a number: **Missions**, for the charter, and **Invariants**, where each top-level bullet is one rule. Links are reduced to their words, a trailing `_(source)_` note moves to `provenance`, and comments and code fences are skipped. A constitution with no Invariants section is refused. Deciding which of its sentences are law is a person's job.

## 3. Derived and manual assertions

Both live in `invariants.yaml`, told apart by `provenance`, so no schema changes:

- **Derived** — carries `constitution:<path>#<mark>`, where the mark is a hash of the rule's wording. The constitution owns the `statement`. People own the rest: id, scope, class, enforcement, weights and status.
- **Manual** — carries no such entry. A sync never touches it.

A new derived assertion is a `CAND-*` with `status: inferred`, so it is not enforced until a person ratifies it. Its scope is the tracked files and folders the rule names in code spans. When it names none, the scope is `**` with a `# REVIEW` comment.

## 4. What a sync does

| In the constitution | In the program | Result |
|---|---|---|
| Same wording | Live | Nothing |
| Reworded | Live | `statement` and mark change; id, scope, weights and status stay |
| Gone | `INV-*` | `status: retired`; the entry stays, because ids are never reused |
| Gone | `CAND-*` | Entry dropped; it was never law |
| New | — | A new `CAND-*` |
| Still there | `retired` or `amended` | Reported as a conflict, for a person to settle |

A reworded rule is recognised by the words it shares with the old one (Dice ≥ 0.5, best match first). It keeps its status, because the amendment that reworded it was itself ratified by a person. An entry laid out in a way the sync did not write is refused, not guessed at.

## 5. Who writes, and when

INV-001 holds: **no command here writes `.program/`.** `init` and `sync` print a patch that a person applies and commits. `--out` writes a draft anywhere except the program store.

`gwtp program sync --check` is what keeps the program current. In CI it fails any change that edits the constitution without the matching `.program/` edit, so the two reach `main` in the same pull request and the program is never behind.

```bash
gwtp program init | git apply      # first time
gwtp program sync | git apply      # after the constitution changes
gwtp program sync --check          # in CI
gwtp program show                  # what holds, and where it came from
```

## 6. Judging a change (designed, not built)

A derived rule is loaded and tracked today, but mostly not evaluated:

- `enforcement: judgment` needs a model judge, and none is seated. The verdict is `abstain`.
- `enforcement: deterministic` picks a built-in judge by `class`, and that judge does not read the statement. The import judge knows only forge libraries, so it returns `aligned` for a rule about any other import, broken or not. **Do not mark a derived rule `deterministic` until this is fixed.**

The fix is for an assertion to carry its own check (a forbidden import list, a protected path), and for a judge to abstain when it has no check for the rule it was handed.

## 7. Evaluating the agents that commit (designed, not built)

INV-003 keeps authorship away from judges, and the ledger has no author field on purpose (ADR-0003). So an agent is never judged. Its changes are, blind, and the results are added up afterwards:

1. Judges rule on the change without knowing who made it.
2. A separate report reads the commit of each event from git and finds the agent in its author or `Co-Authored-By:` trailer.
3. It groups verdicts by registered agent: drift rate, severity, rules most often broken, and cost where the run recorded one.

Only registered machine agents are reported. People never are: a meter on people is the failure ADR-0003 exists to prevent.
