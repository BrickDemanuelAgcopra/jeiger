/**
 * Monetization ▸ Certified Partner Program — the console's pure vocabulary
 * (TASK-106f · `MON-3`; feature map §39 "Certified Partner Program", §40;
 * ADR-162, ADR-163).
 *
 * Every control the console draws is derived from the contracts' own tables,
 * so a button exists only where the service would accept it:
 *
 * - a program's open/close from `certifiedProgramTransition`;
 * - an application's decisions from `certificationTransition` over the
 *   administrator's `CERTIFICATION_DECISIONS` (withdrawing is the business's);
 *   which of them needs a reason is read from `CertificationDecisionInputSchema`
 *   itself, and certify is offered only when the latest audit passed (the
 *   service's `audit_required`);
 * - the audit form from `certificationAuditable`;
 * - a dispute's answer from `referralJobTransition(…, 'resolve')`.
 *
 * `test/unit/certified-partner-consoles.test.ts` sweeps each against its
 * catalogue in both directions.
 *
 * Pure: no `server-only`, so the test and the Client Components import it.
 */

import {
  CERTIFICATION_DECISIONS,
  CERTIFICATION_STATES,
  CERTIFIED_PROGRAM_ACTIONS,
  CertificationDecisionInputSchema,
  IdSchema,
  PARTNER_STATEMENT_STATUSES,
  REFERRAL_JOB_STATES,
  certificationTransition,
  certifiedProgramTransition,
  referralJobTransition,
  type Certification,
  type CertificationDecision,
  type CertificationState,
  type CertifiedCriterion,
  type CertifiedProgramAction,
  type CertifiedProgramState,
  type FairPriceEstimate,
  type PartnerStatementStatus,
  type ReferralJobState,
} from '@jeiger/contracts';

import { amountText, minorUnitsOf } from '@/lib/enterprise-ads-consoles';

/* -------------------------------------------------------------------- paths */

export const CPP_PATH = '/monetization/certified-partner-program';
export const APPLICATIONS_PATH = `${CPP_PATH}/applications`;
export const REFERRAL_JOBS_PATH = `${CPP_PATH}/referral-jobs`;
export const STATEMENTS_PATH = `${CPP_PATH}/statements`;

export function programPath(id: string): string {
  return `${CPP_PATH}/programs/${encodeURIComponent(id)}`;
}

export function applicationPath(id: string): string {
  return `${APPLICATIONS_PATH}/${encodeURIComponent(id)}`;
}

export function referralJobPath(id: string): string {
  return `${REFERRAL_JOBS_PATH}/${encodeURIComponent(id)}`;
}

/** A business's own console page (Businesses ▸ All/Pending/Claimed, `permission.business.read`). */
export function businessPath(id: string): string {
  return `/businesses/all-pending-claimed/${encodeURIComponent(id)}`;
}

export function statementPath(id: string): string {
  return `${STATEMENTS_PATH}/${encodeURIComponent(id)}`;
}

/* ----------------------------------------------------------------- programs */

export const PROGRAM_ACTION_LABELS: Readonly<
  Record<CertifiedProgramAction, { readonly label: string; readonly effect: string }>
> = {
  open: {
    label: 'Open to applications',
    effect:
      'Businesses listed in the category may apply. The criteria are frozen from now on, because audits cite them.',
  },
  close: {
    label: 'Close',
    effect:
      'No new applications. Members keep their standing, their badge and their referred jobs (PRD §12 q1097).',
  },
};

/** The transitions allowed from a state, in the catalogue's order. */
export function programActionsFor(state: CertifiedProgramState): readonly CertifiedProgramAction[] {
  return CERTIFIED_PROGRAM_ACTIONS.filter(
    (action) => certifiedProgramTransition(state, action) !== null,
  );
}

/** The criteria are editable only while the program is a draft (`certifiedProgramUpdateIssue`). */
export function criteriaEditable(state: CertifiedProgramState): boolean {
  return state === 'draft';
}

/* ---------------------------------------------------------- certifications */

export const CERTIFICATION_DECISION_LABELS: Readonly<
  Record<CertificationDecision, { readonly label: string; readonly effect: string }>
> = {
  review: {
    label: 'Start review',
    effect: 'Audits can be recorded from now on.',
  },
  certify: {
    label: 'Certify',
    effect: 'The business earns the badge and its won leads in the category become referred jobs.',
  },
  reject: {
    label: 'Reject',
    effect: 'Ends the application. The business may apply again as a new application.',
  },
  suspend: {
    label: 'Suspend',
    effect: 'Withholds the badge and new referrals until reinstated. Jobs already open stay.',
  },
  reinstate: {
    label: 'Reinstate',
    effect: 'Restores the badge and new referrals.',
  },
  revoke: {
    label: 'Revoke',
    effect: 'Ends the membership for good. A new application would be a new row.',
  },
};

/**
 * Whether a decision must carry a reason — read from the write schema the
 * service parses with, so the form cannot disagree with it.
 */
export function decisionNeedsReason(action: CertificationDecision): boolean {
  return !CertificationDecisionInputSchema.safeParse({ action, reason: null }).success;
}

/** The administrator's decisions allowed from a state, in the catalogue's order. */
export function certificationDecisionsFor(
  state: CertificationState,
): readonly CertificationDecision[] {
  return CERTIFICATION_DECISIONS.filter(
    (action) => certificationTransition(state, action) !== null,
  );
}

/**
 * The decisions to draw for one application. Certify is allowed by the
 * machine from `under_review`, but the service refuses it (`audit_required`)
 * unless the **latest** audit passed every criterion, so it is drawn only
 * then; `certifyWaits` says why it is missing.
 */
export function decisionsToDraw(certification: Pick<Certification, 'state' | 'audits'>): {
  readonly decisions: readonly CertificationDecision[];
  readonly certifyWaits: boolean;
} {
  const allowed = certificationDecisionsFor(certification.state);
  const latestPassed = certification.audits.at(-1)?.passed === true;
  if (!allowed.includes('certify') || latestPassed) {
    return { decisions: allowed, certifyWaits: false };
  }
  return { decisions: allowed.filter((action) => action !== 'certify'), certifyWaits: true };
}

export const CERTIFICATION_STATE_TONES: Readonly<
  Record<CertificationState, 'success' | 'warning' | 'danger' | 'neutral'>
> = {
  applied: 'warning',
  under_review: 'warning',
  certified: 'success',
  suspended: 'danger',
  rejected: 'neutral',
  revoked: 'danger',
  withdrawn: 'neutral',
};

/* ------------------------------------------------------------ referred jobs */

export const REFERRAL_JOB_STATE_LABELS: Readonly<Record<ReferralJobState, string>> = {
  awaiting_value: 'Awaiting value',
  reported: 'Reported',
  disputed: 'Disputed',
};

/** Only a disputed job can be answered (`referralJobTransition(…, 'resolve')`). */
export function jobResolvable(state: ReferralJobState): boolean {
  return referralJobTransition(state, 'resolve') !== null;
}

/* --------------------------------------------------------------- statements */

export const STATEMENT_STATUS_LABELS: Readonly<
  Record<
    PartnerStatementStatus,
    { readonly label: string; readonly tone: 'success' | 'warning' | 'danger' | 'neutral' }
  >
> = {
  pending: { label: 'Pending', tone: 'warning' },
  paid: { label: 'Paid', tone: 'success' },
  failed: { label: 'Failed — past due', tone: 'danger' },
  nothing_due: { label: 'Nothing due', tone: 'neutral' },
};

/** A failed statement's `lastError` as a sentence. Anything else is the provider's decline code. */
export function statementErrorText(code: string | null): string {
  if (code === null) return '—';
  if (code === 'no_method') return 'The billing member has no saved card.';
  if (code === 'no_billing_member') return 'The business has no billing member.';
  return `Declined (${code}).`;
}

/* -------------------------------------------------------- the line editors */

/** One refusal on a line editor, already worded for its textarea. */
export interface LineProblem {
  readonly path: 'criteria' | 'estimates';
  readonly message: string;
}

/** The criteria as `key | label`, one per line. */
export function criteriaText(criteria: readonly CertifiedCriterion[]): string {
  return criteria.map((criterion) => `${criterion.key} | ${criterion.label}`).join('\n');
}

function linesOf(text: string): string[] {
  return text
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

/** The textarea back as criteria; the schema judges keys, labels and duplicates. */
export function criteriaFromText(text: string): CertifiedCriterion[] {
  return linesOf(text).map((line) => {
    const [key = '', ...rest] = line.split('|').map((part) => part.trim());
    return { key, label: rest.join(' | ') };
  });
}

/** The ranges as `key | label | country | currency | low | high`, amounts in the currency's units. */
export function estimatesText(estimates: readonly FairPriceEstimate[]): string {
  return estimates
    .map((estimate) =>
      [
        estimate.key,
        estimate.label,
        estimate.region,
        estimate.currency,
        amountText(estimate.lowMinor, estimate.currency),
        amountText(estimate.highMinor, estimate.currency),
      ].join(' | '),
    )
    .join('\n');
}

const CURRENCY = /^[A-Z]{3}$/u;

/**
 * The textarea back as ranges. An amount is converted in **its own line's
 * currency** (`minorUnitsOf`: no thousands separators, no more decimals than
 * the currency has); a line that cannot be read is named rather than guessed,
 * and the schema judges the rest (low ≤ high, one range per job and country).
 */
export function estimatesFromText(text: string): {
  readonly estimates: FairPriceEstimate[];
  readonly problems: readonly LineProblem[];
} {
  const estimates: FairPriceEstimate[] = [];
  const problems: LineProblem[] = [];
  linesOf(text).forEach((line, index) => {
    const parts = line.split('|').map((part) => part.trim());
    const where = `Line ${index + 1}`;
    if (parts.length !== 6) {
      problems.push({
        path: 'estimates',
        message: `${where}: expected six parts — key | label | country | currency | low | high.`,
      });
      return;
    }
    const [key = '', label = '', regionText = '', currencyText = '', low = '', high = ''] = parts;
    const region = regionText.toUpperCase();
    const currency = currencyText.toUpperCase();
    if (!CURRENCY.test(currency)) {
      problems.push({
        path: 'estimates',
        message: `${where}: ${currencyText} is not a currency code.`,
      });
      return;
    }
    const lowMinor = minorUnitsOf(low, currency);
    const highMinor = minorUnitsOf(high, currency);
    if (lowMinor === null || highMinor === null) {
      problems.push({
        path: 'estimates',
        message: `${where}: the low and high ends are plain amounts in ${currency}, e.g. 80.00.`,
      });
      return;
    }
    estimates.push({ key, label, region, currency, lowMinor, highMinor });
  });
  return { estimates, problems };
}

/**
 * Where a refusal lands. Criteria and ranges are one textarea each, so
 * `criteria.2.label` becomes `criteria`, prefixed with its line; every other
 * path is its own box.
 */
export function programErrorTarget(
  path: string,
  message: string,
): { readonly path: string; readonly message: string } {
  const line = /^(criteria|estimates)\.(\d+)(?:\.(.+))?$/u.exec(path);
  if (line !== null) {
    const where = line[3] === undefined ? '' : ` (${line[3]})`;
    return { path: line[1] ?? path, message: `Line ${Number(line[2]) + 1}${where}: ${message}` };
  }
  return { path, message };
}

/* ----------------------------------------------------------------- outcomes */

/** The outcomes a redirect lands with (`?done=`) — a closed list, the P52 rule. */
export const CPP_OUTCOMES = {
  created: 'Created as a draft. Nobody can apply until it opens.',
  opened: 'Opened. Businesses listed in the category may apply.',
  closed: 'Closed to new applications. Members keep their standing.',
  audited: 'The audit was recorded. It can never be edited.',
  reviewed: 'Under review. Audits can be recorded now.',
  certified: 'Certified. The badge is shown and won leads become referred jobs.',
  rejected: 'Rejected.',
  suspended: 'Suspended. The badge and new referrals are withheld.',
  reinstated: 'Reinstated. The badge and new referrals are back.',
  revoked: 'Revoked.',
  upheld:
    'Upheld. The commission moved to the corrected value; the difference is an entry of its own.',
  dismissed: 'Rejected. The commission stands.',
} as const;
export type CppOutcome = keyof typeof CPP_OUTCOMES;

export const OUTCOME_OF_PROGRAM_ACTION: Readonly<Record<CertifiedProgramAction, CppOutcome>> = {
  open: 'opened',
  close: 'closed',
};

export const OUTCOME_OF_DECISION: Readonly<Record<CertificationDecision, CppOutcome>> = {
  review: 'reviewed',
  certify: 'certified',
  reject: 'rejected',
  suspend: 'suspended',
  reinstate: 'reinstated',
  revoke: 'revoked',
};

export function cppOutcomeOf(value: unknown): CppOutcome | undefined {
  return typeof value === 'string' && Object.hasOwn(CPP_OUTCOMES, value)
    ? (value as CppOutcome)
    : undefined;
}

/* ------------------------------------------------------------- list filters */

type Params = Readonly<Record<string, string | string[] | undefined>>;

function one(params: Params, name: string): string | undefined {
  const raw = params[name];
  const text = typeof raw === 'string' ? raw.trim() : '';
  return text.length === 0 ? undefined : text;
}

function idParam(params: Params, name: string): string | undefined {
  const value = one(params, name);
  return value !== undefined && IdSchema.safeParse(value).success ? value : undefined;
}

function member<T extends string>(list: readonly T[], value: string | undefined): T | undefined {
  return list.find((entry) => entry === value);
}

/** Applications' GET filters; anything unreadable is dropped, never sent. */
export function applicationFilterOf(params: Params): {
  readonly programId?: string;
  readonly state?: CertificationState;
  readonly after?: string;
} {
  const programId = idParam(params, 'programId');
  const state = member(CERTIFICATION_STATES, one(params, 'state'));
  const after = idParam(params, 'after');
  return {
    ...(programId === undefined ? {} : { programId }),
    ...(state === undefined ? {} : { state }),
    ...(after === undefined ? {} : { after }),
  };
}

export function referralJobFilterOf(params: Params): {
  readonly state?: ReferralJobState;
  readonly after?: string;
} {
  const state = member(REFERRAL_JOB_STATES, one(params, 'state'));
  const after = idParam(params, 'after');
  return {
    ...(state === undefined ? {} : { state }),
    ...(after === undefined ? {} : { after }),
  };
}

export function statementFilterOf(params: Params): {
  readonly status?: PartnerStatementStatus;
  readonly businessId?: string;
  readonly after?: string;
} {
  const status = member(PARTNER_STATEMENT_STATUSES, one(params, 'status'));
  const businessId = idParam(params, 'businessId');
  const after = idParam(params, 'after');
  return {
    ...(status === undefined ? {} : { status }),
    ...(businessId === undefined ? {} : { businessId }),
    ...(after === undefined ? {} : { after }),
  };
}

/** A list's URL: every filter kept, empty ones dropped. */
export function listHref(
  path: string,
  filter: Readonly<Record<string, string | undefined>>,
): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(filter)) {
    if (value !== undefined && value.length > 0) search.set(key, value);
  }
  const text = search.toString();
  return text.length === 0 ? path : `${path}?${text}`;
}

/** An instant as the console prints it (UTC, minutes). */
export function instantText(iso: string | null): string {
  return iso === null ? '—' : `${iso.slice(0, 16).replace('T', ' ')} UTC`;
}
