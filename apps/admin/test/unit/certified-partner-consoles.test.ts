/**
 * Monetization ▸ Certified Partner Program — the pure vocabulary
 * (TASK-106f · `MON-3`). Every control is swept against the contracts table
 * the service asks, in both directions: a button for every allowed move and
 * none for a refused one. The line editors round-trip amounts in zero-, two-
 * and three-decimal currencies and name a line they cannot read.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  CERTIFICATION_DECISIONS,
  CERTIFICATION_STATES,
  CERTIFIED_PROGRAM_ACTIONS,
  CERTIFIED_PROGRAM_STATES,
  COMMISSION_ENTRY_CAUSES,
  PARTNER_STATEMENT_STATUSES,
  REFERRAL_JOB_STATES,
  CertifiedProgramInputSchema,
  certificationTransition,
  certifiedProgramTransition,
  referralJobTransition,
  type CertificationAudit,
} from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import {
  CERTIFICATION_DECISION_LABELS,
  CERTIFICATION_STATE_TONES,
  CPP_OUTCOMES,
  OUTCOME_OF_DECISION,
  OUTCOME_OF_PROGRAM_ACTION,
  PROGRAM_ACTION_LABELS,
  REFERRAL_JOB_STATE_LABELS,
  STATEMENT_STATUS_LABELS,
  applicationFilterOf,
  certificationDecisionsFor,
  cppOutcomeOf,
  criteriaEditable,
  criteriaFromText,
  criteriaText,
  decisionNeedsReason,
  decisionsToDraw,
  estimatesFromText,
  estimatesText,
  jobResolvable,
  listHref,
  programActionsFor,
  programErrorTarget,
  referralJobFilterOf,
  statementErrorText,
  statementFilterOf,
} from '../../src/lib/certified-partner-consoles';

const ID = '11111111-1111-4111-8111-111111111111';

function audit(passed: boolean): CertificationAudit {
  return {
    id: ID,
    results: [{ criterionKey: 'licensed', passed, note: null }],
    note: null,
    passed,
    auditedAt: '2026-10-05T10:00:00.000Z',
  };
}

describe('the program controls', () => {
  it('draws exactly the transitions certifiedProgramTransition allows, from every state', () => {
    for (const state of CERTIFIED_PROGRAM_STATES) {
      for (const action of CERTIFIED_PROGRAM_ACTIONS) {
        expect(programActionsFor(state).includes(action), `${state} × ${action}`).toBe(
          certifiedProgramTransition(state, action) !== null,
        );
      }
    }
  });

  it('labels every action and lands each on an outcome', () => {
    for (const action of CERTIFIED_PROGRAM_ACTIONS) {
      expect(PROGRAM_ACTION_LABELS[action].label.length).toBeGreaterThan(0);
      expect(CPP_OUTCOMES[OUTCOME_OF_PROGRAM_ACTION[action]]).toBeDefined();
    }
  });

  it('lets a draft alone change its criteria (certifiedProgramUpdateIssue)', () => {
    expect(CERTIFIED_PROGRAM_STATES.filter((state) => criteriaEditable(state))).toEqual(['draft']);
  });
});

describe('the decisions', () => {
  it('draws exactly the administrator moves certificationTransition allows, from every state', () => {
    for (const state of CERTIFICATION_STATES) {
      for (const action of CERTIFICATION_DECISIONS) {
        expect(certificationDecisionsFor(state).includes(action), `${state} × ${action}`).toBe(
          certificationTransition(state, action) !== null,
        );
      }
    }
  });

  it('never offers the business’s own withdraw', () => {
    for (const state of CERTIFICATION_STATES) {
      expect(certificationDecisionsFor(state) as readonly string[]).not.toContain('withdraw');
    }
  });

  it('reads which decisions need a reason from the write schema', () => {
    expect(CERTIFICATION_DECISIONS.filter((action) => decisionNeedsReason(action))).toEqual([
      'reject',
      'suspend',
      'revoke',
    ]);
  });

  it('labels, tones and lands every decision and state', () => {
    for (const action of CERTIFICATION_DECISIONS) {
      expect(CERTIFICATION_DECISION_LABELS[action].effect.length).toBeGreaterThan(0);
      expect(CPP_OUTCOMES[OUTCOME_OF_DECISION[action]]).toBeDefined();
    }
    for (const state of CERTIFICATION_STATES)
      expect(CERTIFICATION_STATE_TONES[state]).toBeDefined();
  });

  it('offers certify only once the latest audit passed (the service’s audit_required)', () => {
    expect(decisionsToDraw({ state: 'under_review', audits: [] })).toEqual({
      decisions: ['reject'],
      certifyWaits: true,
    });
    expect(decisionsToDraw({ state: 'under_review', audits: [audit(true)] })).toEqual({
      decisions: ['certify', 'reject'],
      certifyWaits: false,
    });
    // The latest decides: a pass followed by a failure waits again.
    expect(
      decisionsToDraw({ state: 'under_review', audits: [audit(true), audit(false)] }).certifyWaits,
    ).toBe(true);
    // Where certify is not a move at all, nothing waits for it.
    expect(decisionsToDraw({ state: 'certified', audits: [] })).toEqual({
      decisions: ['suspend', 'revoke'],
      certifyWaits: false,
    });
    expect(decisionsToDraw({ state: 'revoked', audits: [audit(true)] })).toEqual({
      decisions: [],
      certifyWaits: false,
    });
  });
});

describe('referred jobs and statements', () => {
  it('answers a dispute only where referralJobTransition allows resolve', () => {
    for (const state of REFERRAL_JOB_STATES) {
      expect(jobResolvable(state), state).toBe(referralJobTransition(state, 'resolve') !== null);
      expect(REFERRAL_JOB_STATE_LABELS[state].length).toBeGreaterThan(0);
    }
    expect(REFERRAL_JOB_STATES.filter((state) => jobResolvable(state))).toEqual(['disputed']);
  });

  it('labels every statement status and words each failure', () => {
    for (const status of PARTNER_STATEMENT_STATUSES) {
      expect(STATEMENT_STATUS_LABELS[status].label.length).toBeGreaterThan(0);
    }
    expect(statementErrorText(null)).toBe('—');
    expect(statementErrorText('no_method')).toMatch(/no saved card/u);
    expect(statementErrorText('no_billing_member')).toMatch(/no billing member/u);
    expect(statementErrorText('card_declined')).toBe('Declined (card_declined).');
  });

  it('labels every commission cause the job page draws', () => {
    const page = readFileSync(
      resolve(
        import.meta.dirname,
        '../../src/app/(admin)/monetization/certified-partner-program/referral-jobs/[jobId]/page.tsx',
      ),
      'utf8',
    );
    for (const cause of COMMISSION_ENTRY_CAUSES) expect(page).toContain(`${cause}:`);
  });
});

describe('the line editors', () => {
  it('round-trips criteria and keeps a label that contains the separator', () => {
    const criteria = [
      { key: 'licensed', label: 'Holds a current trade licence' },
      { key: 'insured', label: 'Liability | £2m' },
    ];
    expect(criteriaFromText(criteriaText(criteria))).toEqual(criteria);
    expect(criteriaFromText('\n  licensed |  Licensed  \n\n')).toEqual([
      { key: 'licensed', label: 'Licensed' },
    ]);
  });

  it('converts each range in its own currency’s exponent and round-trips it', () => {
    const text = [
      'drain | Clearing a drain | ca | cad | 80.5 | 150',
      'boiler | Boiler service | JP | JPY | 9000 | 15000',
      'leak | Leak | KW | KWD | 1.250 | 3.5',
    ].join('\n');
    const { estimates, problems } = estimatesFromText(text);
    expect(problems).toEqual([]);
    expect(estimates).toEqual([
      {
        key: 'drain',
        label: 'Clearing a drain',
        region: 'CA',
        currency: 'CAD',
        lowMinor: 8050,
        highMinor: 15_000,
      },
      {
        key: 'boiler',
        label: 'Boiler service',
        region: 'JP',
        currency: 'JPY',
        lowMinor: 9000,
        highMinor: 15_000,
      },
      {
        key: 'leak',
        label: 'Leak',
        region: 'KW',
        currency: 'KWD',
        lowMinor: 1250,
        highMinor: 3500,
      },
    ]);
    expect(estimatesFromText(estimatesText(estimates)).estimates).toEqual(estimates);
    expect(CertifiedProgramInputSchema.shape.estimates.safeParse(estimates).success).toBe(true);
  });

  it('names a line it cannot read rather than guessing', () => {
    const { estimates, problems } = estimatesFromText(
      [
        'ok | Fine | CA | CAD | 1 | 2',
        'short | Too few | CA | CAD | 1',
        'money | Separator | CA | CAD | 1,250 | 2000',
        'cents | Yen cents | JP | JPY | 10.5 | 20',
        'code | Bad code | CA | C$ | 1 | 2',
      ].join('\n'),
    );
    expect(estimates.map((estimate) => estimate.key)).toEqual(['ok']);
    expect(problems.map((problem) => problem.message.slice(0, 7))).toEqual([
      'Line 2:',
      'Line 3:',
      'Line 4:',
      'Line 5:',
    ]);
  });

  it('lands a positional refusal on its textarea with its line', () => {
    expect(programErrorTarget('criteria.1.key', 'Invalid')).toEqual({
      path: 'criteria',
      message: 'Line 2 (key): Invalid',
    });
    expect(programErrorTarget('estimates.0.highMinor', 'Too low')).toEqual({
      path: 'estimates',
      message: 'Line 1 (highMinor): Too low',
    });
    expect(programErrorTarget('estimates', 'One range per job and country.')).toEqual({
      path: 'estimates',
      message: 'One range per job and country.',
    });
    expect(programErrorTarget('name', 'Required')).toEqual({ path: 'name', message: 'Required' });
  });
});

describe('outcomes and filters', () => {
  it('accepts only its own outcomes', () => {
    expect(cppOutcomeOf('certified')).toBe('certified');
    expect(cppOutcomeOf('toString')).toBeUndefined();
    expect(cppOutcomeOf(['certified'])).toBeUndefined();
  });

  it('drops a filter it cannot read rather than sending it', () => {
    expect(applicationFilterOf({ programId: ID, state: 'applied', after: ID })).toEqual({
      programId: ID,
      state: 'applied',
      after: ID,
    });
    expect(applicationFilterOf({ programId: 'nope', state: 'pending', after: '' })).toEqual({});
    expect(referralJobFilterOf({ state: 'disputed' })).toEqual({ state: 'disputed' });
    expect(referralJobFilterOf({ state: 'open' })).toEqual({});
    expect(statementFilterOf({ status: 'failed', businessId: ` ${ID} ` })).toEqual({
      status: 'failed',
      businessId: ID,
    });
    expect(statementFilterOf({ status: 'late', businessId: 'acme' })).toEqual({});
  });

  it('keeps every filter in a list link and drops the empty ones', () => {
    expect(listHref('/x', { state: 'applied', programId: undefined, after: '' })).toBe(
      '/x?state=applied',
    );
    expect(listHref('/x', {})).toBe('/x');
  });
});
