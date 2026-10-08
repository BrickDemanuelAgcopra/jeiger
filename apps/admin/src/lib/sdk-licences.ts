/**
 * Monetization ▸ API Plans & Metering ▸ SDK licences — the console's pure
 * vocabulary (TASK-107j · `MON-4`; feature map §39 "Third-party technology /
 * SDK licensing … SDK license manager, keys, usage metering, revenue-share";
 * ADR-172, ADR-173).
 *
 * Every control is derived from the contracts' own tables, so a button exists
 * only where the service would accept it:
 *
 * - a licence's activate/suspend/reinstate/end from `sdkLicenceTransition`,
 *   the reason box from `sdkLicenceActionNeedsReason`; the moves that **open**
 *   a licence (activate, reinstate) are drawn only while the licensee partner
 *   is `active` — the service's `licensee_not_active` — and otherwise the
 *   reason is said in their place (`sdkLicenceMovesToDraw`);
 * - nothing on an ended licence is writable (the service's `licence_ended`);
 * - Revoke only on an `active` key (the service's `already_revoked`);
 * - an invoice is never written here: it is raised by the billing run, paid
 *   by the licensee's member and declared by the licensee (ADR-173).
 *
 * The console never mints a key: the admin routes have none, and a `jsk_`
 * secret is shown once to the licensee who will hold it (PRD §12 q1199).
 *
 * `test/unit/sdk-licences.test.ts` sweeps each against its catalogue.
 *
 * Pure: no `server-only`, so the test and the Client Components import it.
 */

import {
  IdSchema,
  SDK_ENGINES,
  SDK_INVOICE_KINDS,
  SDK_INVOICE_STATUSES,
  SDK_LICENCE_ACTIONS,
  SDK_LICENCE_STATES,
  sdkLicenceActionNeedsReason,
  sdkLicenceTransition,
  sdkMonthOf,
  type Partner,
  type PartnerState,
  type SdkBillingStatus,
  type SdkEngine,
  type SdkInvoiceKind,
  type SdkInvoiceStatus,
  type SdkKeyStatus,
  type SdkLicenceAction,
  type SdkLicenceState,
} from '@jeiger/contracts';

import { API_PLANS_PATH } from '@/lib/api-plans';

/* -------------------------------------------------------------------- paths */

export const SDK_LICENCES_PATH = `${API_PLANS_PATH}/sdk-licences`;
export const SDK_INVOICES_PATH = `${SDK_LICENCES_PATH}/invoices`;

export function sdkLicencePath(id: string): string {
  return `${SDK_LICENCES_PATH}/licences/${encodeURIComponent(id)}`;
}

export function sdkInvoicePath(id: string): string {
  return `${SDK_INVOICES_PATH}/${encodeURIComponent(id)}`;
}

/* ------------------------------------------------------------------ engines */

export const SDK_ENGINE_LABELS: Readonly<
  Record<SdkEngine, { readonly label: string; readonly route: string }>
> = {
  rps: { label: 'RPS game engine', route: 'POST /public/engines/rps/matches' },
  matching: { label: 'Matching engine', route: 'POST /public/engines/matching/rankings' },
  reviews: { label: 'Review engine', route: 'POST /public/engines/reviews/aggregates' },
};

/* ----------------------------------------------------------------- licences */

export const SDK_LICENCE_STATE_TONES: Readonly<
  Record<SdkLicenceState, 'success' | 'warning' | 'danger' | 'neutral'>
> = {
  draft: 'warning',
  active: 'success',
  suspended: 'danger',
  ended: 'neutral',
};

export const SDK_LICENCE_STATE_TEXT: Readonly<Record<SdkLicenceState, string>> = {
  draft: 'Issued, not yet open: its keys can be minted, but every engine call is refused.',
  active: 'Open: its keys are served on each day of its term, while the licensee is active.',
  suspended: 'Stopped: every call with its keys is refused until it is reinstated.',
  ended: 'Ended for good. Its keys are refused and nothing about it can change.',
};

export const SDK_LICENCE_ACTION_LABELS: Readonly<
  Record<SdkLicenceAction, { readonly label: string; readonly effect: string }>
> = {
  activate: {
    label: 'Activate',
    effect: 'Its keys are served from the first day of its term, on the next call.',
  },
  suspend: {
    label: 'Suspend',
    effect: 'Every call with its keys is refused at once, until it is reinstated.',
  },
  reinstate: {
    label: 'Reinstate',
    effect: 'Its keys are served again, on the terms they had.',
  },
  end: {
    label: 'End',
    effect: 'For good: its keys are refused and nothing about it can change again.',
  },
};

/** The actions that open a licence — the service asks an active licensee partner first. */
export const OPENING_SDK_LICENCE_ACTIONS: readonly SdkLicenceAction[] = ['activate', 'reinstate'];

/** The actions `sdkLicenceTransition` allows from a state, in the catalogue's order. */
export function sdkLicenceActionsFor(state: SdkLicenceState): readonly SdkLicenceAction[] {
  return SDK_LICENCE_ACTIONS.filter((action) => sdkLicenceTransition(state, action) !== null);
}

/** Of these actions, the ones whose press needs a reason. */
export function sdkLicenceReasonNeededFor(
  actions: readonly SdkLicenceAction[],
): readonly SdkLicenceAction[] {
  return actions.filter((action) => sdkLicenceActionNeedsReason(action));
}

/**
 * The moves drawn for a licence, and the one sentence said in place of those
 * withheld. `licenseeState` is the licensee partner's state as the page read
 * it, or `undefined` when it could not be read — then every allowed move is
 * drawn and the service judges (`licensee_not_active`).
 */
export function sdkLicenceMovesToDraw(
  state: SdkLicenceState,
  licenseeState: PartnerState | undefined,
): { readonly draw: readonly SdkLicenceAction[]; readonly waits: string | null } {
  const allowed = sdkLicenceActionsFor(state);
  if (licenseeState === undefined || licenseeState === 'active') {
    return { draw: allowed, waits: null };
  }
  const withheld = allowed.filter((action) => OPENING_SDK_LICENCE_ACTIONS.includes(action));
  if (withheld.length === 0) return { draw: allowed, waits: null };
  const verb = withheld.map((action) => SDK_LICENCE_ACTION_LABELS[action].label.toLowerCase());
  return {
    draw: allowed.filter((action) => !withheld.includes(action)),
    waits: `The licensee partner is ${licenseeState}, so the licence cannot ${verb.join(' or ')} until the partner is active.`,
  };
}

/** An ended licence changes nothing: no terms, no move, no revocation it would need. */
export function sdkLicenceWritable(state: SdkLicenceState): boolean {
  return state !== 'ended';
}

/**
 * Whether a partner may be issued a licence — the service's `mayHoldLicence`
 * (q1187): an `integration` partner that is a business and not terminated.
 */
export function mayHoldSdkLicence(
  partner: Pick<Partner, 'kind' | 'businessId' | 'state'>,
): boolean {
  return (
    partner.kind === 'integration' && partner.businessId !== null && partner.state !== 'terminated'
  );
}

/**
 * Why a licence's keys are or are not served today, in one sentence: the
 * order the gateway asks in (ADR-172 §6) as far as the licence itself can say.
 */
export function sdkServingText(licence: {
  readonly state: SdkLicenceState;
  readonly inForce: boolean;
  readonly billingStatus: SdkBillingStatus;
}): string {
  if (licence.state !== 'active') return `Refused: the licence is ${licence.state}.`;
  if (!licence.inForce) return 'Refused: today is outside its term.';
  if (licence.billingStatus === 'past_due') {
    return 'Refused with 402: a bill failed and is unpaid.';
  }
  return 'Served, while the licensee partner is active and the switch is on.';
}

/* ------------------------------------------------------------------ billing */

export const SDK_BILLING_STATUS_TONES: Readonly<Record<SdkBillingStatus, 'success' | 'danger'>> = {
  current: 'success',
  past_due: 'danger',
};

export const SDK_BILLING_STATUS_TEXT: Readonly<Record<SdkBillingStatus, string>> = {
  current: 'Every bill is paid, pending, or owed nothing.',
  past_due:
    'A bill failed and is unpaid: its keys answer 402 until the licensee pays it by hand. No administrator decided this, and none can lift it here (PRD §12 q1196).',
};

/* ------------------------------------------------------------------- keys */

export const SDK_KEY_STATUS_TONES: Readonly<Record<SdkKeyStatus, 'success' | 'neutral'>> = {
  active: 'success',
  revoked: 'neutral',
};

/** Revoke only a live key — a second revocation is the service's `already_revoked`. */
export function sdkKeyRevocable(status: SdkKeyStatus): boolean {
  return status === 'active';
}

/* ----------------------------------------------------------------- invoices */

export const SDK_INVOICE_KIND_LABELS: Readonly<Record<SdkInvoiceKind, string>> = {
  licence: 'Licence invoice',
  rev_share: 'Rev-share statement',
};

export const SDK_INVOICE_STATUS_TONES: Readonly<
  Record<SdkInvoiceStatus, 'success' | 'warning' | 'danger' | 'neutral'>
> = { pending: 'warning', paid: 'success', failed: 'danger', nothing_due: 'neutral' };

export const SDK_INVOICE_STATUS_TEXT: Readonly<Record<SdkInvoiceStatus, string>> = {
  pending: 'Raised and owed; the charge to the payer’s saved card may be in flight.',
  paid: 'The money arrived.',
  failed:
    'Declined, no saved card, or no payer: the licence is past due until the licensee pays it by hand.',
  nothing_due:
    'Priced at zero — no fee row, a row in another currency, or one that charges nothing.',
};

/** What a bill is priced on, in words. */
export function sdkInvoiceBaseText(invoice: {
  readonly kind: SdkInvoiceKind;
  readonly calls: number | null;
}): string {
  if (invoice.kind === 'licence') {
    return `${(invoice.calls ?? 0).toLocaleString('en-GB')} metered calls (sdk_licence)`;
  }
  return 'the declared gross (sdk_rev_share)';
}

/**
 * Why a bill's last charge failed, in words where `SdkInvoicesService` names
 * the reason; a card's own decline code (`card_declined`) is shown as Stripe
 * sent it.
 */
export const SDK_INVOICE_ERROR_TEXT: Readonly<Record<string, string>> = {
  no_billing_member: 'nobody at the licensee has taken the bills on (Become the payer).',
  no_method: 'the payer has no saved card.',
  failed: 'the charge failed.',
  cancelled: 'the payment was cancelled.',
};

export function sdkInvoiceErrorText(lastError: string | null): string {
  if (lastError === null) return '—';
  const words = SDK_INVOICE_ERROR_TEXT[lastError];
  return words === undefined ? lastError : `${lastError} — ${words}`;
}

/* -------------------------------------------------------------------- usage */

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/u;

/** The `?month=` a usage panel shows: a `YYYY-MM`, or this UTC month when absent or unreadable. */
export function sdkUsageMonthOf(
  value: unknown,
  now: Date,
): { readonly month: string; readonly adjusted: boolean } {
  const current = sdkMonthOf(now);
  if (value === undefined) return { month: current, adjusted: false };
  return typeof value === 'string' && MONTH.test(value)
    ? { month: value, adjusted: false }
    : { month: current, adjusted: true };
}

/** A month of days as one row per day with a cell per engine — engines absent are zero. */
export function sdkUsageGrid(
  days: readonly { readonly day: string; readonly engine: SdkEngine; readonly calls: number }[],
): { readonly day: string; readonly calls: Readonly<Record<SdkEngine, number>> }[] {
  const byDay = new Map<string, Record<SdkEngine, number>>();
  for (const entry of days) {
    const row = byDay.get(entry.day) ?? { rps: 0, matching: 0, reviews: 0 };
    row[entry.engine] += entry.calls;
    byDay.set(entry.day, row);
  }
  return [...byDay.entries()]
    .toSorted(([a], [b]) => a.localeCompare(b))
    .map(([day, calls]) => ({ day, calls }));
}

/* ----------------------------------------------------------------- outcomes */

/** The outcomes a redirect lands with (`?done=`) — a closed list, the P52 rule. */
export const SDK_OUTCOMES = {
  issued: 'Issued as a draft. The licensee can mint its keys; activate it to serve them.',
  saved: 'The terms were saved. They apply from the next engine call.',
  activated: 'Active. Its keys are served on each day of its term.',
  suspended: 'Suspended. Every call with its keys is refused.',
  reinstated: 'Reinstated. Its keys are served again.',
  ended: 'Ended. Nothing about this licence can change any more.',
  key_revoked: 'The key was revoked. The next call with it is refused with 401.',
} as const;
export type SdkOutcome = keyof typeof SDK_OUTCOMES;

export const OUTCOME_OF_SDK_ACTION: Readonly<Record<SdkLicenceAction, SdkOutcome>> = {
  activate: 'activated',
  suspend: 'suspended',
  reinstate: 'reinstated',
  end: 'ended',
};

export function sdkOutcomeOf(value: unknown): SdkOutcome | undefined {
  return typeof value === 'string' && Object.hasOwn(SDK_OUTCOMES, value)
    ? (value as SdkOutcome)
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

/** The registry's GET filters; anything unreadable is dropped, never sent. */
export function sdkLicenceFilterOf(params: Params): {
  readonly state?: SdkLicenceState;
  readonly after?: string;
} {
  const state = member(SDK_LICENCE_STATES, one(params, 'state'));
  const after = idParam(params, 'after');
  return {
    ...(state === undefined ? {} : { state }),
    ...(after === undefined ? {} : { after }),
  };
}

export function sdkInvoiceFilterOf(params: Params): {
  readonly licenceId?: string;
  readonly kind?: SdkInvoiceKind;
  readonly status?: SdkInvoiceStatus;
  readonly after?: string;
} {
  const licenceId = idParam(params, 'licenceId');
  const kind = member(SDK_INVOICE_KINDS, one(params, 'kind'));
  const status = member(SDK_INVOICE_STATUSES, one(params, 'status'));
  const after = idParam(params, 'after');
  return {
    ...(licenceId === undefined ? {} : { licenceId }),
    ...(kind === undefined ? {} : { kind }),
    ...(status === undefined ? {} : { status }),
    ...(after === undefined ? {} : { after }),
  };
}

/** Whether a typed licence id filter was dropped as unreadable — said, never silently ignored. */
export function droppedLicenceId(params: Params): boolean {
  return one(params, 'licenceId') !== undefined && idParam(params, 'licenceId') === undefined;
}

/** The engines a form sent, in catalogue order; anything else is left for the schema to refuse. */
export function enginesOf(values: readonly unknown[]): unknown[] {
  const sent = new Set(values);
  const catalogue = new Set<unknown>(SDK_ENGINES);
  return [
    ...SDK_ENGINES.filter((engine) => sent.has(engine)),
    ...values.filter((value) => !catalogue.has(value)),
  ];
}
