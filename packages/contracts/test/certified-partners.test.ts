/**
 * The Certified Partner Program's pure rules and the commission engine
 * (TASK-106a · `MON-3`). The engine is property-tested: whatever the fee row
 * says and however often a value is revised or a dispute upheld,
 *
 * - a job never owes more than it was worth;
 * - a claw-back never takes back more than was charged;
 * - the entries always sum to what the job owes under its fixed terms now.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  AUDITABLE_CERTIFICATION_STATES,
  businessBadgeWords,
  CERTIFICATION_DECISIONS,
  certificationAuditable,
  CERTIFICATION_STATES,
  CERTIFIED_PROGRAM_ACTIONS,
  CERTIFIED_PROGRAM_STATES,
  CertificationDecisionInputSchema,
  CertificationListSchema,
  CertificationPageSchema,
  CertifiedProgramInputSchema,
  computeBusinessBadges,
  certificationAuditIssue,
  certificationAuditPassed,
  certificationTransition,
  certifiedProgramTransition,
  certifiedProgramUpdateIssue,
  commissionNetOf,
  commissionStepTo,
  fairPriceEstimatesFor,
  fairPricesShown,
  LIVE_CERTIFICATION_STATES,
  membershipFeeOf,
  PARTNER_REJECTIONS,
  PARTNER_STATEMENT_STATUSES,
  partnerStatementPayable,
  partnerStatementTermsOf,
  PartnerStatementSchema,
  REFERRAL_JOB_ACTIONS,
  REFERRAL_JOB_STATES,
  ReferralDisputeResolutionSchema,
  referralCommissionOf,
  referralJobTransition,
  referringProgramOf,
  statementMonthOf,
  statementMonthStart,
  type CertificationAction,
  type CertificationState,
  type CommissionEntryKind,
  type ReferralFeeTerms,
} from '../src/index.js';

const CATEGORY = '11111111-1111-4111-8111-111111111111';
const LICENSED = { key: 'licensed', label: 'Holds a current licence' };
const INSURED = { key: 'insured', label: 'Carries liability insurance' };
const criteria = [LICENSED, INSURED];

const program = {
  categoryId: CATEGORY,
  name: 'Certified Plumbers',
  description: null,
  badgeLabel: 'Certified Plumber',
  criteria,
  estimates: [
    {
      key: 'water_heater',
      label: 'Water heater install',
      region: 'CA',
      currency: 'CAD',
      lowMinor: 120_000,
      highMinor: 240_000,
    },
  ],
};

const result = (criterionKey: string, passed = true) => ({ criterionKey, passed, note: null });
const parseResolution = (input: object) => ReferralDisputeResolutionSchema.safeParse(input).success;

const pct = (bps: number, extra: Partial<ReferralFeeTerms> = {}) => ({
  feeType: 'pct' as const,
  value: bps,
  tiers: null,
  min: null,
  max: null,
  ...extra,
});

describe('programs', () => {
  it('opens a draft, closes an open program and reopens a closed one — nothing else', () => {
    const table = Object.fromEntries(
      CERTIFIED_PROGRAM_STATES.flatMap((from) =>
        CERTIFIED_PROGRAM_ACTIONS.map((action) => [
          `${from}:${action}`,
          certifiedProgramTransition(from, action),
        ]),
      ),
    );
    expect(table).toEqual({
      'draft:open': 'open',
      'draft:close': null,
      'open:open': null,
      'open:close': 'closed',
      'closed:open': 'open',
      'closed:close': null,
    });
  });

  it('accepts a program and refuses duplicate criteria, a reversed range and a repeated range', () => {
    expect(CertifiedProgramInputSchema.safeParse(program).success).toBe(true);
    expect(
      CertifiedProgramInputSchema.safeParse({ ...program, criteria: [LICENSED, LICENSED] }).success,
    ).toBe(false);
    const [estimate] = program.estimates;
    expect(
      CertifiedProgramInputSchema.safeParse({
        ...program,
        estimates: [{ ...estimate, lowMinor: 300_000 }],
      }).success,
    ).toBe(false);
    expect(
      CertifiedProgramInputSchema.safeParse({ ...program, estimates: [estimate, estimate] })
        .success,
    ).toBe(false);
    expect(CertifiedProgramInputSchema.safeParse({ ...program, criteria: [] }).success).toBe(false);
    expect(CertifiedProgramInputSchema.safeParse({ ...program, extra: 1 }).success).toBe(false);
  });

  it('freezes criteria once a program has opened, and nothing else', () => {
    const renamed = [{ ...LICENSED, label: 'Licensed' }, INSURED];
    expect(certifiedProgramUpdateIssue({ state: 'draft', criteria }, { criteria: renamed })).toBe(
      null,
    );
    expect(certifiedProgramUpdateIssue({ state: 'open', criteria }, { criteria })).toBe(null);
    expect(certifiedProgramUpdateIssue({ state: 'open', criteria }, { criteria: renamed })).toBe(
      'criteria_frozen',
    );
    expect(
      certifiedProgramUpdateIssue({ state: 'closed', criteria }, { criteria: [INSURED] }),
    ).toBe('criteria_frozen');
  });

  it('shows one country’s ranges and nothing about members or criteria', () => {
    const read = fairPriceEstimatesFor({ ...program, id: CATEGORY }, 'CA');
    expect(read.estimates).toEqual([
      {
        key: 'water_heater',
        label: 'Water heater install',
        currency: 'CAD',
        lowMinor: 120_000,
        highMinor: 240_000,
      },
    ]);
    expect(fairPriceEstimatesFor({ ...program, id: CATEGORY }, 'US').estimates).toEqual([]);
    expect(Object.keys(read)).not.toContain('criteria');
  });
});

describe('certifications', () => {
  const ACTIONS: readonly CertificationAction[] = [...CERTIFICATION_DECISIONS, 'withdraw'];

  it('allows exactly the documented transitions', () => {
    const allowed = CERTIFICATION_STATES.flatMap((from) =>
      ACTIONS.flatMap((action) => {
        const to = certificationTransition(from, action);
        return to === null ? [] : [`${from} -${action}-> ${to}`];
      }),
    );
    expect(allowed.toSorted()).toEqual(
      [
        'applied -review-> under_review',
        'applied -reject-> rejected',
        'applied -withdraw-> withdrawn',
        'under_review -certify-> certified',
        'under_review -reject-> rejected',
        'under_review -withdraw-> withdrawn',
        'certified -suspend-> suspended',
        'certified -revoke-> revoked',
        'certified -withdraw-> withdrawn',
        'suspended -reinstate-> certified',
        'suspended -revoke-> revoked',
        'suspended -withdraw-> withdrawn',
      ].toSorted(),
    );
  });

  it('treats rejected, revoked and withdrawn as terminal and everything else as live', () => {
    const terminal = CERTIFICATION_STATES.filter((state) =>
      ACTIONS.every((action) => certificationTransition(state, action) === null),
    );
    expect(terminal.toSorted()).toEqual(['rejected', 'revoked', 'withdrawn']);
    const live = CERTIFICATION_STATES.filter(
      (state) => !terminal.includes(state),
    ) as CertificationState[];
    expect([...LIVE_CERTIFICATION_STATES].toSorted()).toEqual(live.toSorted());
  });

  it('requires a reason to reject, suspend or revoke', () => {
    for (const action of CERTIFICATION_DECISIONS) {
      const needs = ['reject', 'suspend', 'revoke'].includes(action);
      expect(CertificationDecisionInputSchema.safeParse({ action, reason: null }).success).toBe(
        !needs,
      );
      expect(CertificationDecisionInputSchema.safeParse({ action, reason: 'why' }).success).toBe(
        true,
      );
    }
  });

  it('accepts an audit only when it names every criterion once', () => {
    expect(certificationAuditIssue(criteria, [result('licensed'), result('insured')])).toBe(null);
    expect(certificationAuditIssue(criteria, [result('licensed')])).toBe('missing_criterion');
    expect(
      certificationAuditIssue(criteria, [result('licensed'), result('insured'), result('bonded')]),
    ).toBe('unknown_criterion');
    expect(
      certificationAuditIssue(criteria, [
        result('licensed'),
        result('licensed'),
        result('insured'),
      ]),
    ).toBe('duplicate_criterion');
    expect(certificationAuditPassed([result('licensed'), result('insured')])).toBe(true);
    expect(certificationAuditPassed([result('licensed'), result('insured', false)])).toBe(false);
    expect(certificationAuditPassed([])).toBe(false);
  });

  it('audits only a review or a member, never an application or a closed row', () => {
    expect(CERTIFICATION_STATES.filter((state) => certificationAuditable(state))).toEqual([
      ...AUDITABLE_CERTIFICATION_STATES,
    ]);
    // Every auditable state is live, and `applied` needs a review first.
    for (const state of AUDITABLE_CERTIFICATION_STATES) {
      expect(LIVE_CERTIFICATION_STATES).toContain(state);
    }
    expect(certificationAuditable('applied')).toBe(false);
  });

  it('reads the admin page with its cursor and a business list without one (TASK-106f)', () => {
    const certification = {
      id: '11111111-1111-4111-8111-111111111111',
      programId: '22222222-2222-4222-8222-222222222222',
      programName: 'Certified plumbing',
      badgeLabel: 'Certified',
      businessId: '33333333-3333-4333-8333-333333333333',
      state: 'applied',
      reason: null,
      appliedAt: '2026-10-05T10:00:00.000Z',
      certifiedAt: null,
      decidedAt: null,
      billingStatus: 'current',
      audits: [],
    };
    expect(
      CertificationPageSchema.safeParse({ items: [certification], nextAfter: null }).success,
    ).toBe(true);
    expect(
      CertificationPageSchema.safeParse({ items: [certification], nextAfter: certification.id })
        .success,
    ).toBe(true);
    // The two strict schemas refuse each other's shape: the admin page carries a cursor.
    expect(
      CertificationListSchema.safeParse({ items: [certification], nextAfter: null }).success,
    ).toBe(false);
    expect(CertificationPageSchema.safeParse({ items: [certification] }).success).toBe(false);
  });

  it('awards the certified badge only when told so', () => {
    const base = {
      createdAt: new Date('2020-01-01'),
      claimedAt: null,
      verifiedAt: null,
      licenseVerifiedAt: null,
      hotAndNewDays: 30,
    };
    const at = new Date('2026-10-04');
    expect(computeBusinessBadges({ ...base, certified: true }, at)).toEqual(['certified']);
    expect(computeBusinessBadges({ ...base, certified: false }, at)).toEqual([]);
    expect(computeBusinessBadges(base, at)).toEqual([]);
  });
});

describe('referred jobs', () => {
  it('reports, revises, disputes and resolves — nothing else', () => {
    const allowed = REFERRAL_JOB_STATES.flatMap((from) =>
      REFERRAL_JOB_ACTIONS.flatMap((action) => {
        const to = referralJobTransition(from, action);
        return to === null ? [] : [`${from} -${action}-> ${to}`];
      }),
    );
    expect(allowed.toSorted()).toEqual(
      [
        'awaiting_value -report-> reported',
        'reported -report-> reported',
        'reported -dispute-> disputed',
        'disputed -resolve-> reported',
      ].toSorted(),
    );
  });

  it('picks the most specific program on the lead’s category path', () => {
    const path = ['home', 'plumbing', 'drains'];
    const broad = { id: 'p1', categoryId: 'home' };
    const narrow = { id: 'p2', categoryId: 'plumbing' };
    expect(referringProgramOf(path, [broad, narrow])).toBe(narrow);
    expect(referringProgramOf(path, [broad])).toBe(broad);
    expect(referringProgramOf(path, [{ id: 'p3', categoryId: 'electrical' }])).toBe(null);
    expect(referringProgramOf([], [broad])).toBe(null);
  });

  it('names a corrected value only when a dispute is upheld', () => {
    expect(parseResolution({ outcome: 'upheld', valueMinor: 0, note: 'never happened' })).toBe(
      true,
    );
    expect(parseResolution({ outcome: 'upheld', valueMinor: null, note: 'x' })).toBe(false);
    expect(parseResolution({ outcome: 'rejected', valueMinor: null, note: 'x' })).toBe(true);
    expect(parseResolution({ outcome: 'rejected', valueMinor: 10, note: 'x' })).toBe(false);
  });
});

describe('the commission engine', () => {
  it('charges a percentage of the job, rounded half up', () => {
    expect(referralCommissionOf(pct(1_000), 123_456).feeAmount).toBe(12_346);
    expect(referralCommissionOf(pct(250), 199).feeAmount).toBe(5);
  });

  it('charges a fixed fee whatever the value, but never more than the job was worth', () => {
    const fixed = { feeType: 'fixed' as const, value: 5_000, tiers: null, min: null, max: null };
    expect(referralCommissionOf(fixed, 80_000).feeAmount).toBe(5_000);
    expect(referralCommissionOf(fixed, 3_000).feeAmount).toBe(3_000);
    expect(referralCommissionOf(fixed, 0).feeAmount).toBe(0);
  });

  it('applies a ladder and the row’s floor, capped at the value', () => {
    const tiered = {
      feeType: 'tiered' as const,
      value: null,
      tiers: [
        { upTo: 100_000, bps: 1_000, fixed: 0 },
        { upTo: null, bps: 500, fixed: 0 },
      ],
      min: 2_000,
      max: null,
    };
    expect(referralCommissionOf(tiered, 300_000).feeAmount).toBe(10_000 + 10_000);
    expect(referralCommissionOf(tiered, 5_000).feeAmount).toBe(2_000);
    expect(referralCommissionOf(tiered, 1_500).feeAmount).toBe(1_500);
  });

  it('charges nothing without terms', () => {
    expect(referralCommissionOf(null, 1_000_000)).toEqual({
      feeAmount: 0,
      rawAmount: 0,
      clampedBy: null,
    });
  });

  it('refuses a negative or fractional value', () => {
    expect(() => referralCommissionOf(pct(100), -1)).toThrow(RangeError);
    expect(() => referralCommissionOf(pct(100), 1.5)).toThrow(RangeError);
  });

  it('steps up with a charge, down with a claw-back, and not at all when nothing moved', () => {
    expect(commissionStepTo(0, 500)).toEqual({ kind: 'charge', amountMinor: 500 });
    expect(commissionStepTo(500, 200)).toEqual({ kind: 'clawback', amountMinor: 300 });
    expect(commissionStepTo(500, 500)).toBe(null);
    expect(() => commissionStepTo(-1, 0)).toThrow(RangeError);
  });

  const termsArbitrary: fc.Arbitrary<Pick<
    ReferralFeeTerms,
    'feeType' | 'value' | 'tiers' | 'min' | 'max'
  > | null> = fc.oneof(
    fc.constant(null),
    fc.record({
      feeType: fc.constant('pct' as const),
      value: fc.integer({ min: 0, max: 10_000 }),
      tiers: fc.constant(null),
      min: fc.option(fc.integer({ min: 0, max: 50_000 }), { nil: null }),
      max: fc.option(fc.integer({ min: 0, max: 500_000 }), { nil: null }),
    }),
    fc.record({
      feeType: fc.constant('fixed' as const),
      value: fc.integer({ min: 0, max: 100_000 }),
      tiers: fc.constant(null),
      min: fc.constant(null),
      max: fc.constant(null),
    }),
  );

  it('never charges more than the job was worth (property)', () => {
    fc.assert(
      fc.property(termsArbitrary, fc.integer({ min: 0, max: 10_000_000 }), (terms, value) => {
        const { feeAmount } = referralCommissionOf(terms, value);
        return feeAmount >= 0 && feeAmount <= value && Number.isInteger(feeAmount);
      }),
      { numRuns: 2_000 },
    );
  });

  it('keeps the entries summing to what the job owes now, and every claw-back within what was charged (property)', () => {
    fc.assert(
      fc.property(
        termsArbitrary,
        fc.array(fc.integer({ min: 0, max: 10_000_000 }), { minLength: 1, maxLength: 12 }),
        (terms, values) => {
          const entries: { kind: CommissionEntryKind; amountMinor: number }[] = [];
          for (const value of values) {
            const charged = commissionNetOf(entries);
            const step = commissionStepTo(charged, referralCommissionOf(terms, value).feeAmount);
            if (step === null) continue;
            if (step.kind === 'clawback' && step.amountMinor > charged) return false;
            if (step.amountMinor <= 0) return false;
            entries.push(step);
            if (commissionNetOf(entries) < 0) return false;
          }
          const last = values.at(-1) ?? 0;
          return commissionNetOf(entries) === referralCommissionOf(terms, last).feeAmount;
        },
      ),
      { numRuns: 1_000 },
    );
  });

  it('claws back everything when a dispute zeroes the job (property)', () => {
    fc.assert(
      fc.property(termsArbitrary, fc.integer({ min: 0, max: 10_000_000 }), (terms, value) => {
        const charged = referralCommissionOf(terms, value).feeAmount;
        const step = commissionStepTo(charged, referralCommissionOf(terms, 0).feeAmount);
        const entries = charged === 0 ? [] : [{ kind: 'charge' as const, amountMinor: charged }];
        if (step !== null) entries.push(step as { kind: 'charge'; amountMinor: number });
        return commissionNetOf(entries) === 0;
      }),
    );
  });
});

/*
 * TASK-106b · partner billing. Over any sequence of months — memberships,
 * commission charges and claw-backs in any order — no statement charges below
 * zero, a credit is carried rather than refunded, and the amounts charged less
 * the credit still held always equal everything owed.
 */
describe('partner statements', () => {
  it('names the UTC month and its first instant', () => {
    expect(statementMonthOf(new Date('2026-10-31T23:59:59.999Z'))).toBe('2026-10');
    expect(statementMonthOf(new Date('2026-11-01T00:00:00.000Z'))).toBe('2026-11');
    expect(statementMonthStart('2026-02').toISOString()).toBe('2026-02-01T00:00:00.000Z');
    expect(() => statementMonthStart('2026-13')).toThrow(RangeError);
  });

  it('prices a membership as the row on a base of zero: fixed, a min floor, or nothing', () => {
    const row = { tiers: null, min: null, max: null };
    expect(membershipFeeOf(null).feeAmount).toBe(0);
    expect(membershipFeeOf({ ...row, feeType: 'fixed', value: 4_900 }).feeAmount).toBe(4_900);
    expect(membershipFeeOf({ ...row, feeType: 'pct', value: 1_000 }).feeAmount).toBe(0);
    expect(membershipFeeOf({ ...row, feeType: 'pct', value: 1_000, min: 2_500 }).feeAmount).toBe(
      2_500,
    );
    expect(membershipFeeOf({ ...row, feeType: 'fixed', value: 4_900, max: 3_000 }).feeAmount).toBe(
      3_000,
    );
  });

  it('charges a positive total and carries a negative one forward', () => {
    expect(
      partnerStatementTermsOf({
        membershipMinor: 4_900,
        commissionMinor: 1_500,
        creditBroughtMinor: -400,
      }),
    ).toMatchObject({
      totalMinor: 6_000,
      amountMinor: 6_000,
      creditCarriedMinor: 0,
      status: 'pending',
    });
    expect(
      partnerStatementTermsOf({
        membershipMinor: 0,
        commissionMinor: -5_000,
        creditBroughtMinor: -100,
      }),
    ).toMatchObject({
      totalMinor: -5_100,
      amountMinor: 0,
      creditCarriedMinor: -5_100,
      status: 'nothing_due',
    });
    const zero = partnerStatementTermsOf({
      membershipMinor: 0,
      commissionMinor: 0,
      creditBroughtMinor: 0,
    });
    expect(zero).toMatchObject({ amountMinor: 0, status: 'nothing_due' });
    expect(Object.is(zero.creditCarriedMinor, 0)).toBe(true);
  });

  it('refuses a negative membership, a positive credit or a fraction', () => {
    expect(() =>
      partnerStatementTermsOf({ membershipMinor: -1, commissionMinor: 0, creditBroughtMinor: 0 }),
    ).toThrow(RangeError);
    expect(() =>
      partnerStatementTermsOf({ membershipMinor: 0, commissionMinor: 0, creditBroughtMinor: 1 }),
    ).toThrow(RangeError);
    expect(() =>
      partnerStatementTermsOf({ membershipMinor: 0, commissionMinor: 0.5, creditBroughtMinor: 0 }),
    ).toThrow(RangeError);
  });

  it('never charges below zero, and charged less credit held equals everything owed (property)', () => {
    const month = fc.record({
      membershipMinor: fc.integer({ min: 0, max: 100_000 }),
      // A month's commission net: claw-backs may outweigh charges.
      commissionMinor: fc.integer({ min: -500_000, max: 500_000 }),
    });
    fc.assert(
      fc.property(fc.array(month, { minLength: 1, maxLength: 36 }), (months) => {
        let credit = 0;
        let charged = 0;
        let owed = 0;
        for (const { membershipMinor, commissionMinor } of months) {
          const terms = partnerStatementTermsOf({
            membershipMinor,
            commissionMinor,
            creditBroughtMinor: credit,
          });
          if (terms.amountMinor < 0 || terms.creditCarriedMinor > 0) return false;
          if (terms.amountMinor !== 0 && terms.creditCarriedMinor !== 0) return false;
          if (terms.amountMinor + terms.creditCarriedMinor !== terms.totalMinor) return false;
          if ((terms.status === 'pending') !== terms.amountMinor > 0) return false;
          charged += terms.amountMinor;
          owed += membershipMinor + commissionMinor;
          credit = terms.creditCarriedMinor;
        }
        return charged + credit === owed;
      }),
      { numRuns: 2_000 },
    );
  });

  it('reads a statement strictly', () => {
    const statement = {
      id: '00000000-0000-4000-8000-000000000001',
      certificationId: '00000000-0000-4000-8000-000000000002',
      programId: '00000000-0000-4000-8000-000000000003',
      businessId: '00000000-0000-4000-8000-000000000004',
      month: '2026-10',
      currency: 'USD',
      membershipMinor: 4_900,
      commissionMinor: -200,
      creditBroughtMinor: 0,
      amountMinor: 4_700,
      creditCarriedMinor: 0,
      status: 'pending',
      attempts: 0,
      lastError: null,
      createdAt: '2026-10-01T00:35:00.000Z',
      paidAt: null,
      lines: [],
    };
    expect(PartnerStatementSchema.safeParse(statement).success).toBe(true);
    expect(PartnerStatementSchema.safeParse({ ...statement, creditCarriedMinor: 5 }).success).toBe(
      false,
    );
    expect(PartnerStatementSchema.safeParse({ ...statement, month: '2026-1' }).success).toBe(false);
  });
});

describe('paying a statement by hand (TASK-106g)', () => {
  it('is open to a failed statement only — the service and the dashboard both ask this', () => {
    expect(PARTNER_STATEMENT_STATUSES.filter(partnerStatementPayable)).toEqual(['failed']);
  });

  it('lists every refusal once, the billing ones included', () => {
    expect(new Set(PARTNER_REJECTIONS).size).toBe(PARTNER_REJECTIONS.length);
    expect(PARTNER_REJECTIONS).toContain('not_payable');
    expect(PARTNER_REJECTIONS).toContain('switched_off');
  });
});

describe('what a listing shows of its programs (TASK-106h: one rule for the web and the phone)', () => {
  const PLUMBER = {
    programId: '00000000-0000-4000-8000-000000000001',
    badgeLabel: 'Certified Plumber',
  };
  const HEATING = { programId: '00000000-0000-4000-8000-000000000002', badgeLabel: 'Gas Safe' };
  const TWIN = {
    programId: '00000000-0000-4000-8000-000000000003',
    badgeLabel: 'Certified Plumber',
  };

  it('reads `certified` as each program label, in place, and leaves every other badge alone', () => {
    expect(businessBadgeWords(['claimed', 'certified', 'verified'], [PLUMBER, HEATING])).toEqual([
      { kind: 'badge', badge: 'claimed' },
      { kind: 'program', programId: PLUMBER.programId, label: 'Certified Plumber' },
      { kind: 'program', programId: HEATING.programId, label: 'Gas Safe' },
      { kind: 'badge', badge: 'verified' },
    ]);
  });

  it('keeps the badge for the generic word when no program is named', () => {
    expect(businessBadgeWords(['certified'], [])).toEqual([{ kind: 'badge', badge: 'certified' }]);
  });

  it('names no program without the badge, and draws one label once', () => {
    expect(businessBadgeWords(['claimed'], [PLUMBER])).toEqual([
      { kind: 'badge', badge: 'claimed' },
    ]);
    expect(
      businessBadgeWords(['certified', 'certified'], [PLUMBER, TWIN]).map((word) =>
        word.kind === 'program' ? word.label : word.badge,
      ),
    ).toEqual(['Certified Plumber']);
  });

  it('shows only programs that answered with a range, in their order', () => {
    const shown = fairPricesShown([
      rangesBlock('a', 1),
      null,
      rangesBlock('b', 0),
      rangesBlock('c', 2),
    ]);
    expect(shown.map((estimates) => estimates.programId)).toEqual(['a', 'c']);
  });
});

/** A program's answer for one region with `ranges` ranges. */
function rangesBlock(programId: string, ranges: number) {
  return {
    programId,
    categoryId: '00000000-0000-4000-8000-000000000009',
    name: programId,
    badgeLabel: 'x',
    region: 'GB',
    estimates: Array.from({ length: ranges }, (_, index) => ({
      key: `k${String(index)}`,
      label: 'Job',
      currency: 'GBP',
      lowMinor: 100,
      highMinor: 200,
    })),
  };
}
