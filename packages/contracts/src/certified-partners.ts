/**
 * The Certified Partner Program and its commission engine (TASK-106a ·
 * `MON-3`; feature map §39 "Certified Partner Program": "Program builder per
 * category (criteria, audits, badge), membership fee, referral commission
 * engine (% of job revenue or fixed fee), fair-price estimate tool config,
 * payout/claw-back, dispute").
 *
 * Four things live here because a property test can hold them still:
 *
 * - the program's shape (criteria, badge, fair-price ranges) and its machine;
 * - a certification's machine, and the rule that only an audit passing every
 *   criterion can certify;
 * - a referred job's machine;
 * - **the commission engine** — {@link referralCommissionOf} and
 *   {@link commissionStepTo}. A job's commission is the `referral_commission`
 *   `fee_schedule` row's terms, **fixed on the job the first time its value is
 *   reported**, applied to the value and capped at it. Every later change (a
 *   revised value, an upheld dispute) is a *step* to a new target — a `charge`
 *   for an increase, a `clawback` for a decrease — appended, never edited, so
 *   the entries always sum to the commission the job owes now and a claw-back
 *   can never take back more than was charged.
 *
 * No number here is a fee. The rate is a `fee_schedule` row (`MON-1`), which
 * ships empty; an unpriced program charges nothing (PRD §12 q1095).
 */

import { z } from 'zod';

import {
  applyFee,
  FeeTierSchema,
  FEE_TYPES,
  type AppliedFee,
  type FeeScheduleRow,
} from './fees.js';
import {
  CountryCodeSchema,
  CurrencyCodeSchema,
  IdSchema,
  IsoDateTimeSchema,
  MinorUnitsSchema,
} from './primitives.js';

/*
 * ---------------------------------------------------------------------------
 * Programs
 * ---------------------------------------------------------------------------
 */

/**
 * `draft` → `open` ⇄ `closed`. Only an `open` program takes applications; a
 * `closed` one keeps its members and their referred jobs (closing a program is
 * not revoking anybody — PRD §12 q1097).
 */
export const CERTIFIED_PROGRAM_STATES = ['draft', 'open', 'closed'] as const;
export const CertifiedProgramStateSchema = z.enum(CERTIFIED_PROGRAM_STATES);
export type CertifiedProgramState = z.infer<typeof CertifiedProgramStateSchema>;

export const CERTIFIED_PROGRAM_ACTIONS = ['open', 'close'] as const;
export const CertifiedProgramActionSchema = z.enum(CERTIFIED_PROGRAM_ACTIONS);
export type CertifiedProgramAction = z.infer<typeof CertifiedProgramActionSchema>;

const PROGRAM_TRANSITIONS: Readonly<
  Record<CertifiedProgramState, Partial<Record<CertifiedProgramAction, CertifiedProgramState>>>
> = {
  draft: { open: 'open' },
  open: { close: 'closed' },
  closed: { open: 'open' },
};

/** The state an action moves a program to, or `null` when the action is not allowed from there. */
export function certifiedProgramTransition(
  from: CertifiedProgramState,
  action: CertifiedProgramAction,
): CertifiedProgramState | null {
  return PROGRAM_TRANSITIONS[from][action] ?? null;
}

const KEY = /^[a-z][a-z0-9_]{1,39}$/u;

/** One thing an audit checks. The key is what an audit result names; the label is what an auditor reads. */
export const CertifiedCriterionSchema = z
  .object({
    key: z.string().regex(KEY),
    label: z.string().trim().min(1).max(200),
  })
  .strict();
export type CertifiedCriterion = z.infer<typeof CertifiedCriterionSchema>;

/**
 * Feature map §39 "fair-price estimate tool config": a typical price range for
 * one kind of job in one country, in that country's currency. A range, not a
 * price — what a consumer should expect to pay, never what a member must charge.
 */
export const FairPriceEstimateSchema = z
  .object({
    key: z.string().regex(KEY),
    label: z.string().trim().min(1).max(120),
    region: CountryCodeSchema,
    currency: CurrencyCodeSchema,
    lowMinor: MinorUnitsSchema.min(0),
    highMinor: MinorUnitsSchema.min(0),
  })
  .strict()
  .refine((estimate) => estimate.lowMinor <= estimate.highMinor, {
    message: 'The low end of a range cannot exceed the high end.',
    path: ['highMinor'],
  });
export type FairPriceEstimate = z.infer<typeof FairPriceEstimateSchema>;

const CriteriaSchema = z
  .array(CertifiedCriterionSchema)
  .min(1)
  .max(20)
  .refine((criteria) => new Set(criteria.map((c) => c.key)).size === criteria.length, {
    message: 'Criterion keys must be unique.',
  });

const EstimatesSchema = z
  .array(FairPriceEstimateSchema)
  .max(200)
  .refine(
    (estimates) => new Set(estimates.map((e) => `${e.key}:${e.region}`)).size === estimates.length,
    { message: 'One range per job and country.' },
  );

/** What an administrator writes. A program's criteria are frozen once it has opened (audits cite them). */
export const CertifiedProgramInputSchema = z
  .object({
    categoryId: IdSchema,
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().max(2000).nullable(),
    badgeLabel: z.string().trim().min(1).max(40),
    criteria: CriteriaSchema,
    estimates: EstimatesSchema,
  })
  .strict();
export type CertifiedProgramInput = z.infer<typeof CertifiedProgramInputSchema>;

/** An update replaces every editable field; `categoryId` never changes. */
export const CertifiedProgramUpdateSchema = CertifiedProgramInputSchema.omit({ categoryId: true });
export type CertifiedProgramUpdate = z.infer<typeof CertifiedProgramUpdateSchema>;

export const CertifiedProgramTransitionSchema = z
  .object({ action: CertifiedProgramActionSchema })
  .strict();

/** Why an update to a program that has opened is refused, or `null`. */
export function certifiedProgramUpdateIssue(
  current: {
    readonly state: CertifiedProgramState;
    readonly criteria: readonly CertifiedCriterion[];
  },
  next: { readonly criteria: readonly CertifiedCriterion[] },
): 'criteria_frozen' | null {
  if (current.state === 'draft') return null;
  const same =
    current.criteria.length === next.criteria.length &&
    current.criteria.every(
      (criterion, index) =>
        criterion.key === next.criteria[index]?.key &&
        criterion.label === next.criteria[index]?.label,
    );
  return same ? null : 'criteria_frozen';
}

export const CertifiedProgramSchema = z
  .object({
    id: IdSchema,
    categoryId: IdSchema,
    name: z.string(),
    description: z.string().nullable(),
    badgeLabel: z.string(),
    criteria: z.array(CertifiedCriterionSchema),
    estimates: z.array(FairPriceEstimateSchema),
    state: CertifiedProgramStateSchema,
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type CertifiedProgram = z.infer<typeof CertifiedProgramSchema>;

export const CertifiedProgramListSchema = z
  .object({ items: z.array(CertifiedProgramSchema) })
  .strict();
export type CertifiedProgramList = z.infer<typeof CertifiedProgramListSchema>;

/** The public read: an open program's badge and its ranges for one country. No criteria, no members. */
export const FairPriceEstimatesSchema = z
  .object({
    programId: IdSchema,
    categoryId: IdSchema,
    name: z.string(),
    badgeLabel: z.string(),
    region: CountryCodeSchema,
    estimates: z.array(
      z
        .object({
          key: z.string(),
          label: z.string(),
          currency: CurrencyCodeSchema,
          lowMinor: MinorUnitsSchema,
          highMinor: MinorUnitsSchema,
        })
        .strict(),
    ),
  })
  .strict();
export type FairPriceEstimates = z.infer<typeof FairPriceEstimatesSchema>;

/** An open program's ranges for one country, in the order the administrator wrote them. */
export function fairPriceEstimatesFor(
  program: Pick<CertifiedProgram, 'id' | 'categoryId' | 'name' | 'badgeLabel' | 'estimates'>,
  region: string,
): FairPriceEstimates {
  return {
    programId: program.id,
    categoryId: program.categoryId,
    name: program.name,
    badgeLabel: program.badgeLabel,
    region,
    estimates: program.estimates
      .filter((estimate) => estimate.region === region)
      .map(({ key, label, currency, lowMinor, highMinor }) => ({
        key,
        label,
        currency,
        lowMinor,
        highMinor,
      })),
  };
}

/*
 * ---------------------------------------------------------------------------
 * Certifications — a business's application, its audits and its standing
 * ---------------------------------------------------------------------------
 */

/**
 * `applied` → `under_review` → `certified` | `rejected`; `certified` ⇄
 * `suspended`; `revoked` from either; `withdrawn` by the business at any live
 * point. `rejected`, `revoked` and `withdrawn` are terminal: applying again is
 * a new row (one live row per business and program).
 */
export const CERTIFICATION_STATES = [
  'applied',
  'under_review',
  'certified',
  'suspended',
  'rejected',
  'revoked',
  'withdrawn',
] as const;
export const CertificationStateSchema = z.enum(CERTIFICATION_STATES);
export type CertificationState = z.infer<typeof CertificationStateSchema>;

/** The states that hold a business's one place in a program. */
export const LIVE_CERTIFICATION_STATES = [
  'applied',
  'under_review',
  'certified',
  'suspended',
] as const satisfies readonly CertificationState[];

/** What an administrator decides. `withdraw` is the business's own and is not in this list. */
export const CERTIFICATION_DECISIONS = [
  'review',
  'certify',
  'reject',
  'suspend',
  'reinstate',
  'revoke',
] as const;
export const CertificationDecisionSchema = z.enum(CERTIFICATION_DECISIONS);
export type CertificationDecision = z.infer<typeof CertificationDecisionSchema>;

export type CertificationAction = CertificationDecision | 'withdraw';

const CERTIFICATION_TRANSITIONS: Readonly<
  Record<CertificationState, Partial<Record<CertificationAction, CertificationState>>>
> = {
  applied: { review: 'under_review', reject: 'rejected', withdraw: 'withdrawn' },
  under_review: { certify: 'certified', reject: 'rejected', withdraw: 'withdrawn' },
  certified: { suspend: 'suspended', revoke: 'revoked', withdraw: 'withdrawn' },
  suspended: { reinstate: 'certified', revoke: 'revoked', withdraw: 'withdrawn' },
  rejected: {},
  revoked: {},
  withdrawn: {},
};

export function certificationTransition(
  from: CertificationState,
  action: CertificationAction,
): CertificationState | null {
  return CERTIFICATION_TRANSITIONS[from][action] ?? null;
}

/** A decision that ends or interrupts somebody's standing must say why. */
export const CertificationDecisionInputSchema = z
  .object({
    action: CertificationDecisionSchema,
    reason: z.string().trim().min(1).max(1000).nullable(),
  })
  .strict()
  .refine(
    (input) => !['reject', 'suspend', 'revoke'].includes(input.action) || input.reason !== null,
    { message: 'Rejecting, suspending or revoking needs a reason.', path: ['reason'] },
  );
export type CertificationDecisionInput = z.infer<typeof CertificationDecisionInputSchema>;

/** One audit: a result for every criterion of the program, recorded once and never edited. */
export const CertificationAuditInputSchema = z
  .object({
    results: z
      .array(
        z
          .object({
            criterionKey: z.string().regex(KEY),
            passed: z.boolean(),
            note: z.string().trim().max(1000).nullable(),
          })
          .strict(),
      )
      .min(1)
      .max(20),
    note: z.string().trim().max(2000).nullable(),
  })
  .strict();
export type CertificationAuditInput = z.infer<typeof CertificationAuditInputSchema>;

/**
 * Why an audit cannot be recorded against these criteria, or `null`. An audit
 * names every criterion exactly once, and nothing else.
 */
export function certificationAuditIssue(
  criteria: readonly CertifiedCriterion[],
  results: CertificationAuditInput['results'],
): 'missing_criterion' | 'unknown_criterion' | 'duplicate_criterion' | null {
  const known = new Set(criteria.map((criterion) => criterion.key));
  const seen = new Set<string>();
  for (const result of results) {
    if (!known.has(result.criterionKey)) return 'unknown_criterion';
    if (seen.has(result.criterionKey)) return 'duplicate_criterion';
    seen.add(result.criterionKey);
  }
  return seen.size === known.size ? null : 'missing_criterion';
}

/** An audit passes when every result passed. Only a passing latest audit can certify. */
export function certificationAuditPassed(
  results: readonly { readonly passed: boolean }[],
): boolean {
  return results.length > 0 && results.every((result) => result.passed);
}

export const CertificationAuditSchema = z
  .object({
    id: IdSchema,
    results: CertificationAuditInputSchema.shape.results,
    note: z.string().nullable(),
    passed: z.boolean(),
    auditedAt: IsoDateTimeSchema,
  })
  .strict();
export type CertificationAudit = z.infer<typeof CertificationAuditSchema>;

export const CertificationSchema = z
  .object({
    id: IdSchema,
    programId: IdSchema,
    programName: z.string(),
    badgeLabel: z.string(),
    businessId: IdSchema,
    state: CertificationStateSchema,
    reason: z.string().nullable(),
    appliedAt: IsoDateTimeSchema,
    certifiedAt: IsoDateTimeSchema.nullable(),
    decidedAt: IsoDateTimeSchema.nullable(),
    audits: z.array(CertificationAuditSchema),
  })
  .strict();
export type Certification = z.infer<typeof CertificationSchema>;

export const CertificationListSchema = z.object({ items: z.array(CertificationSchema) }).strict();
export type CertificationList = z.infer<typeof CertificationListSchema>;

export const CertificationApplySchema = z.object({ programId: IdSchema }).strict();

/*
 * ---------------------------------------------------------------------------
 * Referred jobs and the commission engine
 * ---------------------------------------------------------------------------
 */

/**
 * `awaiting_value` (a certified member won a referred lead) → `reported` (the
 * member said what the job was worth) ⇄ `disputed` (the member contests the
 * commission; an administrator upholds or rejects). A reported value may be
 * revised while the job is `reported`.
 */
export const REFERRAL_JOB_STATES = ['awaiting_value', 'reported', 'disputed'] as const;
export const ReferralJobStateSchema = z.enum(REFERRAL_JOB_STATES);
export type ReferralJobState = z.infer<typeof ReferralJobStateSchema>;

export const REFERRAL_JOB_ACTIONS = ['report', 'dispute', 'resolve'] as const;
export type ReferralJobAction = (typeof REFERRAL_JOB_ACTIONS)[number];

const JOB_TRANSITIONS: Readonly<
  Record<ReferralJobState, Partial<Record<ReferralJobAction, ReferralJobState>>>
> = {
  awaiting_value: { report: 'reported' },
  reported: { report: 'reported', dispute: 'disputed' },
  disputed: { resolve: 'reported' },
};

export function referralJobTransition(
  from: ReferralJobState,
  action: ReferralJobAction,
): ReferralJobState | null {
  return JOB_TRANSITIONS[from][action] ?? null;
}

/**
 * The fee terms a job's commission is computed with, copied from the
 * `fee_schedule` row the first report resolved — so a later edit to the
 * schedule cannot move the price of a job already struck (the gifts rule).
 * `null` terms mean the program was unpriced at the first report: the job
 * owes nothing, whatever it is later revised to.
 */
export const ReferralFeeTermsSchema = z
  .object({
    feeScheduleId: IdSchema,
    feeType: z.enum(FEE_TYPES),
    value: z.int().nullable(),
    tiers: z.array(FeeTierSchema).nullable(),
    min: MinorUnitsSchema.nullable(),
    max: MinorUnitsSchema.nullable(),
    currency: CurrencyCodeSchema,
  })
  .strict();
export type ReferralFeeTerms = z.infer<typeof ReferralFeeTermsSchema>;

/** The terms a resolved row fixes on a job. */
export function referralFeeTermsOf(
  row: Pick<FeeScheduleRow, 'id' | 'feeType' | 'value' | 'tiers' | 'min' | 'max' | 'currency'>,
): ReferralFeeTerms {
  return {
    feeScheduleId: row.id,
    feeType: row.feeType,
    value: row.value,
    tiers: row.tiers,
    min: row.min,
    max: row.max,
    currency: row.currency,
  };
}

/**
 * **The commission engine.** What a job worth `valueMinor` owes under `terms`.
 *
 * `% of job revenue`, a fixed fee or a ladder — whatever the row says — then
 * **capped at the job's value**: a referral commission is a share of what the
 * job earned, so a fixed fee or a `min` floor never makes a cheap job cost its
 * member more than it brought in, and a job reported at zero (it fell through)
 * owes nothing (PRD §12 q1096). No terms, no commission.
 */
export function referralCommissionOf(
  terms: Pick<ReferralFeeTerms, 'feeType' | 'value' | 'tiers' | 'min' | 'max'> | null,
  valueMinor: number,
): AppliedFee {
  if (!Number.isInteger(valueMinor) || valueMinor < 0) {
    throw new RangeError(`A job value must be a non-negative integer, got ${valueMinor}`);
  }
  if (terms === null) return { feeAmount: 0, rawAmount: 0, clampedBy: null };
  const applied = applyFee(terms, valueMinor);
  return applied.feeAmount > valueMinor ? { ...applied, feeAmount: valueMinor } : applied;
}

export const COMMISSION_ENTRY_KINDS = ['charge', 'clawback'] as const;
export const CommissionEntryKindSchema = z.enum(COMMISSION_ENTRY_KINDS);
export type CommissionEntryKind = z.infer<typeof CommissionEntryKindSchema>;

/** Why an entry was written. */
export const COMMISSION_ENTRY_CAUSES = ['reported', 'revised', 'dispute_upheld'] as const;
export const CommissionEntryCauseSchema = z.enum(COMMISSION_ENTRY_CAUSES);
export type CommissionEntryCause = z.infer<typeof CommissionEntryCauseSchema>;

/** The entries' net: charges less claw-backs. */
export function commissionNetOf(
  entries: readonly { readonly kind: CommissionEntryKind; readonly amountMinor: number }[],
): number {
  return entries.reduce(
    (net, entry) => net + (entry.kind === 'charge' ? entry.amountMinor : -entry.amountMinor),
    0,
  );
}

/**
 * The one entry that moves a job's net commission from `charged` to `target`,
 * or `null` when nothing moves. A claw-back is the difference and nothing more:
 * because `target` is never negative, it never takes back more than was charged.
 */
export function commissionStepTo(
  charged: number,
  target: number,
): { readonly kind: CommissionEntryKind; readonly amountMinor: number } | null {
  if (!Number.isInteger(charged) || charged < 0 || !Number.isInteger(target) || target < 0) {
    throw new RangeError(
      `Commission amounts are non-negative integers, got ${charged} → ${target}`,
    );
  }
  if (target === charged) return null;
  return target > charged
    ? { kind: 'charge', amountMinor: target - charged }
    : { kind: 'clawback', amountMinor: charged - target };
}

export const ReferralValueReportSchema = z
  .object({
    valueMinor: MinorUnitsSchema.min(0).max(100_000_000_000),
    currency: CurrencyCodeSchema,
  })
  .strict();
export type ReferralValueReport = z.infer<typeof ReferralValueReportSchema>;

export const ReferralDisputeSchema = z
  .object({ reason: z.string().trim().min(1).max(1000) })
  .strict();

/**
 * An administrator's answer to a dispute. Upholding names the value the job
 * should be charged on (zero waives it); rejecting keeps the commission.
 */
export const ReferralDisputeResolutionSchema = z
  .object({
    outcome: z.enum(['upheld', 'rejected']),
    valueMinor: MinorUnitsSchema.min(0).max(100_000_000_000).nullable(),
    note: z.string().trim().min(1).max(1000),
  })
  .strict()
  .refine((input) => (input.outcome === 'upheld') === (input.valueMinor !== null), {
    message: 'An upheld dispute names the corrected value; a rejected one does not.',
    path: ['valueMinor'],
  });
export type ReferralDisputeResolution = z.infer<typeof ReferralDisputeResolutionSchema>;

export const CommissionEntrySchema = z
  .object({
    kind: CommissionEntryKindSchema,
    cause: CommissionEntryCauseSchema,
    amountMinor: MinorUnitsSchema,
    currency: CurrencyCodeSchema,
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type CommissionEntry = z.infer<typeof CommissionEntrySchema>;

export const ReferralJobSchema = z
  .object({
    id: IdSchema,
    programId: IdSchema,
    certificationId: IdSchema,
    businessId: IdSchema,
    leadId: IdSchema,
    state: ReferralJobStateSchema,
    region: CountryCodeSchema.nullable(),
    valueMinor: MinorUnitsSchema.nullable(),
    currency: CurrencyCodeSchema.nullable(),
    /** The net commission the job owes now. */
    commissionMinor: MinorUnitsSchema,
    /** `false` when the program was unpriced at the first report. */
    priced: z.boolean(),
    disputeReason: z.string().nullable(),
    resolutionNote: z.string().nullable(),
    wonAt: IsoDateTimeSchema,
    reportedAt: IsoDateTimeSchema.nullable(),
    entries: z.array(CommissionEntrySchema),
  })
  .strict();
export type ReferralJob = z.infer<typeof ReferralJobSchema>;

export const ReferralJobListSchema = z
  .object({ items: z.array(ReferralJobSchema), nextAfter: IdSchema.nullable() })
  .strict();
export type ReferralJobList = z.infer<typeof ReferralJobListSchema>;

/**
 * Of the programs whose category is on a lead's category path (the category
 * and its ancestors, broadest first), the most specific one the business is
 * certified in — a member certified for "Plumbing" earns on a "Drain cleaning"
 * lead, and a narrower program wins over a broader one.
 */
export function referringProgramOf<P extends { readonly categoryId: string }>(
  categoryPath: readonly string[],
  certifiedPrograms: readonly P[],
): P | null {
  for (let index = categoryPath.length - 1; index >= 0; index -= 1) {
    const match = certifiedPrograms.find((program) => program.categoryId === categoryPath[index]);
    if (match !== undefined) return match;
  }
  return null;
}
