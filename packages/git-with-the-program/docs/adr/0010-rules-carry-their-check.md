# ADR-0010: A rule is judged by its own check, and JEV is asked what no check can settle

**Status:** Proposed · **Date:** 2026-12-24 · **Deciders:** Amr, by merging · **Decided in:** the program-sync session

## Context

`.program/` is meant to be what every change is evaluated against. The deterministic judges did not read the rule they were given. Each was picked by the rule's `class` and compared the change with a list in its own code, so a rule the list did not cover came back `aligned`:

- label-studio's rule that its pure layer must not import `vscode`, on a change that imports `vscode`.
- This package's INV-003, on a change that imports the accumulator into a judge.

An `aligned` is counted as evidence that a rule holds, so both were worse than no verdict.

Most rules are not mechanical either. Of the 255 rules in the fleet's constitutions, about six are about imports. The rest need judgment, and the hub is building the place to ask for it: JEV's typed questions (bamr87/bamr87 ADR 0036), which take a question with fixed answers and return a probability for each.

## Options considered

- **A. Add more lists to the judges.** Every repository's rules would live in this package's code, away from the law they enforce.
- **B. Read the check out of the statement.** Convenient, but a misread sentence becomes enforcement nobody ratified.
- **C. Give each rule its own check, and seat a model here for the rest.** Seating needs a bar exam, and there is no case law to examine on. It would also be a second model client, pin and log beside JEV's.
- **D. Give each rule its own check, and put the rest to JEV as a typed question.**

## Decision

**D.**

1. **An assertion may carry a `check`**: `forbidden-imports`, `protected-paths` or `schema-conformance`. It is law, so a person ratifies it with the statement. A judge is picked by the check, never by `class`.
2. **No check, no verdict.** A judge with nothing to read abstains. So does one that met a file it cannot parse.
3. **`enforcement` says how much the check covers.** `deterministic`: all of the rule, so a clean result is `aligned`. `hybrid` or `judgment`: part of it, so a clean result abstains. What a check finds is a violation either way.
4. **The rest is a typed question.** `gwtp judge <id> --question` prints a System One request with three questions: does the change keep the rule, which hunk shows it, how badly. The names carry the rule's id and a digest, so an answer cannot be read against another change, and JEV's record, which keeps names and not text, says which rule was asked about.
5. **The answer is advice.** `--answer` holds it to the verdict contract (no cited hunk, no violation) and shows it beside the ruling, which stays `abstain`. That matches both sides: JEV's modes are off and shadow, and a model rules here only once it is seated (spec 03 §6).

| Job | Who does it |
| --- | --- |
| Decide what a check can settle | gwtp, with no model and no cost |
| Choose, pin and call a model; log the answer, its time and its cost | JEV (`tools/jev/typed/`) |
| Keep verdicts as evidence and fire proposals | gwtp's ledger |
| Say what the agents' work was worth | `jevv`, which never calls a model |

gwtp and JEV share a request format, not code. gwtp names no provider and makes no call (INV-005).

## Consequences

- INV-005 and INV-006 abstain until a person adds their checks. The machine may not (INV-001); a patch is ready.
- A derived rule can be enforced as soon as a person gives it a scope and a check.
- INV-001 gets no check. A blind judge cannot tell a person's edit of `.program/` from a machine's, and would have flagged all seven past ones. `scripts/check-inv001.ts` sees authorship and keeps that job.
- Nothing has been asked of a live model. JEV is off and has no decision model pinned, and its code is not merged, so the request may still change. `src/judge/typed.ts` is the one file that knows its shape.
- Advice becomes a verdict only by seating a judge: settled precedents, a passing bar exam, a ratified manifest.
