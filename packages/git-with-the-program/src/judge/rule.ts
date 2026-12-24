// Implements: docs/spec/03-judge.md §1 (the judgment ladder), docs/adr/0010-rules-carry-their-check.md.
//
// One rule, one change: what the engine can say about it without a model. A rule's own check decides
// what it can read; whatever is left is an `abstain` that says why, and may be asked of a decision
// model as a typed question (./typed.ts). Nothing here ever turns "I could not tell" into `aligned`.
//
// BLIND MODULE (INV-003): sentencing-clean core modules and the deterministic bench only.

import type { Enforcement } from '../core/assertion.js';
import { scopedHunks } from '../core/change.js';
import type { JudgeRef } from '../core/event.js';
import type { SealedEvidence } from '../core/evidence.js';
import type { Verdict } from '../core/verdict.js';

import { seatForCheck } from './deterministic/index.js';

/** `untouched` — nothing in the rule's scope changed. `open` — it did, and no check could settle it. */
export type RulingOutcome = 'ruled' | 'open' | 'untouched';

export interface Ruling {
  readonly outcome: RulingOutcome;
  readonly verdict: Verdict;
  /** The judge that sat, or `null` when the rule carries no check for one to read. */
  readonly judge: JudgeRef | null;
}

export async function judgeRule(enforcement: Enforcement, sealed: SealedEvidence): Promise<Ruling> {
  const rule = sealed.bundle.assertion;
  const seat = seatForCheck(rule.check);
  const abstain = (rationale: string): Verdict => ({
    assertion: rule.id,
    verdict: 'abstain',
    rationale,
  });

  if (scopedHunks(rule.scope, sealed.bundle.hunks).length === 0) {
    return {
      outcome: 'untouched',
      verdict: abstain(
        `Nothing in ${rule.id}'s scope (${rule.scope.join(', ')}) changed, so there is nothing to rule on.`
      ),
      judge: null,
    };
  }
  if (seat === null) {
    return {
      outcome: 'open',
      verdict: abstain(
        `${rule.id} carries no \`check\`, so no program can say whether this change keeps it. A person can add a ` +
          'check to the rule, or the rule can be put to a decision model as a typed question.'
      ),
      judge: null,
    };
  }

  const verdict = await seat.judge(sealed);
  if (verdict.verdict === 'aligned' && enforcement !== 'deterministic') {
    // `deterministic` is a person saying the check covers the whole rule. Anything else says it does not.
    return {
      outcome: 'open',
      verdict: abstain(
        `${rule.id}'s \`${rule.check?.kind}\` check found nothing, but the rule is \`enforcement: ${enforcement}\`: ` +
          'the check covers part of it, and no model judge is seated for the rest.'
      ),
      judge: seat.ref,
    };
  }
  return { outcome: verdict.verdict === 'abstain' ? 'open' : 'ruled', verdict, judge: seat.ref };
}
