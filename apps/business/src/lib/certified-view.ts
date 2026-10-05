/**
 * What the Certified Partner section draws, decided from the contracts tables
 * the partners module asks (TASK-106g · `MON-3`; ADR-162, ADR-163).
 *
 * Pure and free of `server-only`, so a unit test sweeps every rule here
 * against the table it restates.
 *
 * ## A control is drawn only where the service would accept it
 *
 * - **Apply** for an open program only where this business holds **no live
 *   place** in it (`LIVE_CERTIFICATION_STATES` — the unique index the service
 *   answers `conflict` from). `raq` and the program's own switch are asked on
 *   the write alone, with the listing's categories on the request, so the
 *   button is drawn and the write answers (the P81b rule).
 * - **Withdraw** where `certificationTransition(state, 'withdraw')` moves.
 * - **Report / revise** a job's value where `referralJobTransition(state,
 *   'report')` moves; **dispute** where `'dispute'` does. A revision is in
 *   the currency of the first report, so the currency is then fixed.
 * - **Pay** a statement where `partnerStatementPayable` says — the service's
 *   own check.
 *
 * Withdrawing, reporting, disputing and paying are never gated: a switch
 * turned off must not trap a member in a program or in debt.
 */

import {
  DENY_REASONS,
  LIVE_CERTIFICATION_STATES,
  PARTNER_REJECTIONS,
  ReferralDisputeSchema,
  ReferralValueReportSchema,
  certificationTransition,
  partnerStatementPayable,
  referralJobTransition,
  type Certification,
  type CertificationState,
  type CertifiedProgram,
  type PartnerStatementStatus,
  type ReferralJob,
  type ReferralJobState,
  type ReferralValueReport,
} from '@jeiger/contracts';

import { fromZod, type ActionFailure } from '@/actions/action-result';
import { toMinor } from '@/lib/quotes-form';

/* -------------------------------------------------------------- programs */

/** Whether this certification still holds the business's one place in its program. */
export function holdsPlace(state: CertificationState): boolean {
  return (LIVE_CERTIFICATION_STATES as readonly CertificationState[]).includes(state);
}

/** The open programs this business may still apply to: none it holds a live place in. */
export function programsToApply(
  programs: readonly CertifiedProgram[],
  certifications: readonly Pick<Certification, 'programId' | 'state'>[],
): readonly CertifiedProgram[] {
  const held = new Set(certifications.filter((c) => holdsPlace(c.state)).map((c) => c.programId));
  return programs.filter((program) => program.state === 'open' && !held.has(program.id));
}

export function withdrawable(state: CertificationState): boolean {
  return certificationTransition(state, 'withdraw') !== null;
}

/** The badge's tone for a certification's state. */
export const CERTIFICATION_TONES: Readonly<
  Record<CertificationState, 'success' | 'warning' | 'danger' | 'neutral'>
> = {
  applied: 'neutral',
  under_review: 'warning',
  certified: 'success',
  suspended: 'danger',
  rejected: 'danger',
  revoked: 'danger',
  withdrawn: 'neutral',
};

/* ------------------------------------------------------------------ jobs */

export interface JobMoves {
  readonly report: boolean;
  readonly dispute: boolean;
}

export function jobMovesFor(state: ReferralJobState): JobMoves {
  return {
    report: referralJobTransition(state, 'report') !== null,
    dispute: referralJobTransition(state, 'dispute') !== null,
  };
}

export const JOB_TONES: Readonly<Record<ReferralJobState, 'success' | 'warning' | 'neutral'>> = {
  awaiting_value: 'warning',
  reported: 'success',
  disputed: 'neutral',
};

export const VALUE_FIELDS = { value: 'value', currency: 'currency' } as const;
export const DISPUTE_FIELDS = { reason: 'reason' } as const;

/** The form-level line a field refusal carries; the fields say which. */
const CHECK_FIELDS = 'Check the highlighted field.';

type Parsed<T> = { readonly ok: true; readonly data: T } | ActionFailure;

/**
 * The value form, read into the write body. A first report names its
 * currency; a revision is held to the job's own (the service refuses another
 * with `invalid`), so the job's currency wins over whatever the form sent.
 */
export function parseValueForm(
  form: FormData,
  job: Pick<ReferralJob, 'currency'>,
): Parsed<ReferralValueReport> {
  const currency = (
    job.currency ?? String(form.get(VALUE_FIELDS.currency) ?? '').trim()
  ).toUpperCase();
  const value = toMinor(String(form.get(VALUE_FIELDS.value) ?? ''), currency);
  const parsed = ReferralValueReportSchema.safeParse({
    valueMinor: value ?? Number.NaN,
    currency,
  });
  return parsed.success
    ? { ok: true, data: parsed.data }
    : worded(fromZod(parsed.error, CHECK_FIELDS));
}

export function parseDisputeForm(form: FormData): Parsed<{ readonly reason: string }> {
  const parsed = ReferralDisputeSchema.safeParse({
    reason: String(form.get(DISPUTE_FIELDS.reason) ?? ''),
  });
  return parsed.success
    ? { ok: true, data: parsed.data }
    : worded(fromZod(parsed.error, CHECK_FIELDS));
}

/**
 * One sentence per box, in place of zod's ("Too small: expected string to
 * have >=1 characters" was what a browser showed under an empty reason).
 */
const FIELD_SENTENCES: Readonly<Record<string, string>> = {
  valueMinor: 'Enter what the job was worth as a number, like 1250.50.',
  currency: 'Enter a three-letter currency code, like GBP.',
  reason: 'Say why the commission is wrong.',
};

function worded(refusal: ActionFailure): ActionFailure {
  return {
    ...refusal,
    fieldErrors: refusal.fieldErrors.map((error) => ({
      ...error,
      message: FIELD_SENTENCES[error.path] ?? error.message,
    })),
  };
}

/** The form control a write-body path belongs to. */
export function valueControlOf(path: string): string {
  if (path === 'valueMinor') return VALUE_FIELDS.value;
  if (path === 'currency') return VALUE_FIELDS.currency;
  return path;
}

/* ------------------------------------------------------------ statements */

export function statementPayable(status: PartnerStatementStatus): boolean {
  return partnerStatementPayable(status);
}

export const STATEMENT_TONES: Readonly<
  Record<PartnerStatementStatus, 'success' | 'warning' | 'danger' | 'neutral'>
> = {
  pending: 'warning',
  paid: 'success',
  failed: 'danger',
  nothing_due: 'neutral',
};

/**
 * A failed statement's `lastError` as a `messages/` key: the two the billing
 * run writes itself, else `declined` (a provider's decline code, shown beside).
 */
export function statementErrorKey(code: string | null): string | undefined {
  if (code === null) return undefined;
  if (code === 'no_method' || code === 'no_billing_member') return `certified.errors.${code}`;
  return 'certified.errors.declined';
}

/* -------------------------------------------------------------- refusals */

/**
 * Every code this section has a sentence for: the partners module's own
 * reasons, `can()`'s steps (applying is `@Requires('raq')`; the program's
 * switch arrives as `flag`), and the envelope codes a 400, 404 or 503 carries
 * alone (PRD §12 q680 — `not_configured` reaches the browser as
 * `service_unavailable`).
 */
export const CERTIFIED_REFUSALS: readonly string[] = [
  ...PARTNER_REJECTIONS,
  ...DENY_REASONS,
  'validation_failed',
  'idempotency_conflict',
  'service_unavailable',
];

export function certifiedRefusalKey(code: string | undefined): string | undefined {
  if (code === undefined || !CERTIFIED_REFUSALS.includes(code)) return undefined;
  return `certified.refusals.${code}`;
}

/* -------------------------------------------------------------- outcomes */

/** The closed list a redirect's `?done=` may carry, so a URL cannot put words on the page. */
export const CERTIFIED_OUTCOMES = [
  'applied',
  'withdrawn',
  'reported',
  'disputed',
  'payer',
  'paid',
] as const;
export type CertifiedOutcome = (typeof CERTIFIED_OUTCOMES)[number];

export function certifiedOutcomeOf(value: unknown): CertifiedOutcome | undefined {
  return typeof value === 'string' && (CERTIFIED_OUTCOMES as readonly string[]).includes(value)
    ? (value as CertifiedOutcome)
    : undefined;
}

/** A keyset cursor from the query, or `undefined` for the first page. */
export function cursorOf(value: unknown): string | undefined {
  return typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(value)
    ? value
    : undefined;
}
