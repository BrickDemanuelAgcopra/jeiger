/**
 * What the SDK licences section draws, decided from the contracts tables the
 * SDK module asks (TASK-107k · `MON-4`; feature map §39 "Third-party
 * technology / SDK licensing": Third parties "Partner console"; ADR-172,
 * ADR-173).
 *
 * Pure and free of `server-only`, so a unit test sweeps every rule here
 * against the table it restates.
 *
 * ## One node, on the developer's key, with the bills drawn for billing
 *
 * TASK-107c/d's `/businesses/:id/sdk/licences/*` ask two permissions: the
 * licences, their keys and their usage ask `permission.developer.manage` (a
 * licence key is a developer credential, PRD §12 q1189); the bills, the
 * rev-share declaration, paying by hand and becoming the payer ask
 * `permission.billing.manage` (money, ADR-173). Both halves act on one
 * licence only the first can show, so the node is drawn on the developer's
 * key (the data licensing arrangement, TASK-106r) and the Bills page draws
 * its writes for a member who **also** holds billing, saying the permission
 * otherwise. Billing Only holds billing alone and gets no node (q1201).
 *
 * ## A control is drawn only where the service would accept it
 *
 * - **Mint a key** on a licence that has not ended (`licence_ended`). The
 *   `sdk_licensing` switch and `sdk.keys_max_per_licence` are asked by the
 *   service on the write, so they are worded refusals (the P81b rule).
 * - **Revoke** on a live key, whatever the licence's state — never gated.
 * - **Pay** on a failed bill (`sdkInvoicePayable`); a pending one is the run's.
 * - **Declare** for an ended month inside the term that has no statement yet
 *   ({@link declarableMonths}); the service also asks the first activation,
 *   which the wire does not carry, so a month before it is refused in words.
 * - **Become the payer** for a member who is not already it, and only with a
 *   saved card (the service's `no_payment_method`) — else a link to Billing.
 *
 * Nothing here moves a licence: issuing, activating, suspending and ending
 * are JEIGER's (`/admin/sdk/licences`, TASK-107j).
 */

import {
  IdSchema,
  SDK_ENGINES,
  SDK_REJECTIONS,
  SdkKeyInputSchema,
  SdkRevShareDeclarationSchema,
  sdkMonthOf,
  sdkNextMonth,
  type FieldError,
  type PermissionKey,
  type SdkBillingStatus,
  type SdkEngine,
  type SdkInvoice,
  type SdkInvoiceStatus,
  type SdkKeyInput,
  type SdkKeyStatus,
  type SdkLicence,
  type SdkLicenceState,
  type SdkRevShareDeclaration,
  type SdkUsageDay,
} from '@jeiger/contracts';

import { fromZod, type ActionFailure } from '@/actions/action-result';
import { toMinor } from '@/lib/quotes-form';

/* ------------------------------------------------------------ the routes */

export const SDK_SEGMENT = 'sdk';

/** The licences, their keys and their usage ask this, at the business (q1189). */
export const SDK_PERMISSION = 'permission.developer.manage' satisfies PermissionKey;
/** The bills, the declaration, paying and becoming the payer ask this, at the business. */
export const SDK_BILLING_PERMISSION = 'permission.billing.manage' satisfies PermissionKey;

const b = (businessId: string): string => `/b/${encodeURIComponent(businessId)}/${SDK_SEGMENT}`;

export function sdkPath(businessId: string): string {
  return b(businessId);
}

export function sdkLicencePath(businessId: string, licenceId: string): string {
  return `${b(businessId)}/licences/${encodeURIComponent(licenceId)}`;
}

export function sdkBillsPath(businessId: string, licenceId: string): string {
  return `${sdkLicencePath(businessId, licenceId)}/bills`;
}

/** The account's Billing section, where a saved card is added. */
export function sdkCardPath(businessId: string): string {
  return `/b/${encodeURIComponent(businessId)}/billing`;
}

/** Whether a form's id is one; an action refuses before it calls anything otherwise. */
export function isId(value: unknown): value is string {
  return typeof value === 'string' && IdSchema.safeParse(value).success;
}

/* -------------------------------------------------------------- engines */

/** The route each engine answers on (`sdk-engines.controller.ts`), under the public API. */
export const ENGINE_ROUTES: Readonly<Record<SdkEngine, string>> = {
  rps: '/api/v1/public/engines/rps/matches',
  matching: '/api/v1/public/engines/matching/rankings',
  reviews: '/api/v1/public/engines/reviews/aggregates',
};

/* ------------------------------------------------------------- licences */

export const LICENCE_TONES: Readonly<
  Record<SdkLicenceState, 'success' | 'warning' | 'danger' | 'neutral'>
> = {
  draft: 'warning',
  active: 'success',
  suspended: 'danger',
  ended: 'neutral',
};

export const BILLING_TONES: Readonly<Record<SdkBillingStatus, 'success' | 'danger'>> = {
  current: 'success',
  past_due: 'danger',
};

/**
 * Whether the licence's keys are served today, and why not — in the engine
 * gateway's order (ADR-172 §6): the licence's state, its term, then a failed
 * bill (402). The switch and the licensee partner's own standing are asked by
 * the gateway too, and are not on the record, so `served` says "while".
 */
export type Serving = 'served' | 'draft' | 'suspended' | 'ended' | 'outside_term' | 'past_due';

export function servingOf(
  licence: Pick<SdkLicence, 'state' | 'inForce' | 'billingStatus'>,
): Serving {
  if (licence.state !== 'active') return licence.state;
  if (!licence.inForce) return 'outside_term';
  return licence.billingStatus === 'past_due' ? 'past_due' : 'served';
}

/** Whether keys may be minted: an ended licence mints none (`licence_ended`). */
export function mintable(state: SdkLicenceState): boolean {
  return state !== 'ended';
}

/* ----------------------------------------------------------------- keys */

export const KEY_TONES: Readonly<Record<SdkKeyStatus, 'success' | 'neutral'>> = {
  active: 'success',
  revoked: 'neutral',
};

/** Revoke is drawn on a live key, whatever the licence (`already_revoked` otherwise). */
export function revocable(status: SdkKeyStatus): boolean {
  return status === 'active';
}

export const KEY_FIELDS = { name: 'name', allowedCidrs: 'allowedCidrs' } as const;

type Parsed<T> = { readonly ok: true; readonly data: T } | ActionFailure;

const CHECK_FIELDS = 'Check the highlighted field.';

/** One sentence per box, in place of zod's (the TASK-106g rule). */
const KEY_SENTENCES: Readonly<Record<string, string>> = {
  name: 'Name the key in 1 to 80 characters, so you can tell it apart later.',
  allowedCidrs:
    'Write each address range as CIDR, one per line — like 203.0.113.0/24 or 2001:db8::/32 — at most 20.',
};

/** The first problem on each box: the box has one sentence, however many rules it broke. */
function onePerBox(errors: readonly FieldError[]): FieldError[] {
  const seen = new Set<string>();
  return errors.filter((error) => {
    if (seen.has(error.path)) return false;
    seen.add(error.path);
    return true;
  });
}

/** Address ranges typed one per line (commas accepted), blanks dropped, duplicates kept once. */
export function cidrsOf(raw: string): string[] {
  return [
    ...new Set(
      raw
        .split(/[\n,]/u)
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0),
    ),
  ];
}

/** The mint form, read into the write body by contracts' `SdkKeyInputSchema`. */
export function parseKeyForm(form: FormData): Parsed<SdkKeyInput> {
  const parsed = SdkKeyInputSchema.safeParse({
    name: String(form.get(KEY_FIELDS.name) ?? '').trim(),
    allowedCidrs: cidrsOf(String(form.get(KEY_FIELDS.allowedCidrs) ?? '')),
  });
  if (parsed.success) return { ok: true, data: parsed.data };
  const refusal = fromZod(parsed.error, CHECK_FIELDS);
  return {
    ...refusal,
    fieldErrors: onePerBox(
      refusal.fieldErrors.map((error) => {
        // `allowedCidrs.3` is the ranges box as a whole.
        const path = error.path.split('.')[0] ?? error.path;
        return { code: error.code, path, message: KEY_SENTENCES[path] ?? error.message };
      }),
    ),
  };
}

/* ---------------------------------------------------------------- usage */

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/u;

/** The `?month=` the usage panel shows: a `YYYY-MM`, or this UTC month when absent or unreadable. */
export function usageMonthOf(
  value: unknown,
  now: Date,
): { readonly month: string; readonly adjusted: boolean } {
  const current = sdkMonthOf(now);
  if (value === undefined) return { month: current, adjusted: false };
  return typeof value === 'string' && MONTH.test(value)
    ? { month: value, adjusted: false }
    : { month: current, adjusted: true };
}

/** The month before `YYYY-MM`. */
export function previousMonth(month: string): string {
  const year = Number(month.slice(0, 4));
  const index = Number(month.slice(5, 7));
  return index === 1
    ? `${String(year - 1).padStart(4, '0')}-12`
    : `${month.slice(0, 4)}-${String(index - 1).padStart(2, '0')}`;
}

/** The month after, or `null` when that is after this UTC month (nothing is metered yet). */
export function laterMonth(month: string, now: Date): string | null {
  const next = sdkNextMonth(month);
  return next > sdkMonthOf(now) ? null : next;
}

/** A month of days as one row per day with a cell per engine — engines absent are zero. */
export function usageGrid(
  days: readonly Pick<SdkUsageDay, 'day' | 'engine' | 'calls'>[],
): { readonly day: string; readonly calls: Readonly<Record<SdkEngine, number>> }[] {
  const byDay = new Map<string, Record<SdkEngine, number>>();
  for (const entry of days) {
    const row = byDay.get(entry.day) ?? { rps: 0, matching: 0, reviews: 0 };
    row[entry.engine] += entry.calls;
    byDay.set(entry.day, row);
  }
  return [...byDay.entries()]
    .toSorted(([left], [right]) => left.localeCompare(right))
    .map(([day, calls]) => ({ day, calls }));
}

/** The engines a usage grid has columns for: the licence's, in catalogue order, plus any metered. */
export function usageEngines(
  licensed: readonly SdkEngine[],
  days: readonly Pick<SdkUsageDay, 'engine'>[],
): SdkEngine[] {
  const shown = new Set<SdkEngine>([...licensed, ...days.map((day) => day.engine)]);
  return SDK_ENGINES.filter((engine) => shown.has(engine));
}

/* ---------------------------------------------------------------- bills */

export const INVOICE_TONES: Readonly<
  Record<SdkInvoiceStatus, 'success' | 'warning' | 'danger' | 'neutral'>
> = {
  pending: 'warning',
  paid: 'success',
  failed: 'danger',
  nothing_due: 'neutral',
};

/**
 * Why a bill's last charge failed, as a message key: the reasons
 * `SdkInvoicesService` names, else a card's own decline code
 * (`card_declined`), said as a decline with the code beside it.
 */
export const INVOICE_ERRORS = ['no_billing_member', 'no_method', 'failed', 'cancelled'] as const;

export function invoiceErrorKey(code: string | null): string | undefined {
  if (code === null) return undefined;
  return (INVOICE_ERRORS as readonly string[]).includes(code)
    ? `sdk.bills.errors.${code}`
    : 'sdk.bills.errors.declined';
}

/** Who pays the next bills, as the viewer reads it. */
export type Payer = 'nobody' | 'you' | 'someone';

export function payerOf(payerUserId: string | null, viewer: string | undefined): Payer {
  if (payerUserId === null) return 'nobody';
  return viewer !== undefined && payerUserId === viewer ? 'you' : 'someone';
}

/** Whether "Become the payer" is drawn, or why not (`PUT …/payer`, q1197). */
export type TakeOver = 'offer' | 'needs_card';

export function takeOverOf(payer: Payer, hasCard: boolean): TakeOver | null {
  if (payer === 'you') return null;
  return hasCard ? 'offer' : 'needs_card';
}

/** The most months the declaration offers, newest first. */
export const DECLARABLE_MONTHS = 12;

/**
 * The months a rev-share statement may be declared for (q1195): every UTC
 * month that **has ended**, from the term's first month to its last, that has
 * no statement yet — newest first, at most {@link DECLARABLE_MONTHS}. A draft
 * licence owes nothing (it was never activated). The service also starts the
 * span at the first activation, which the wire does not carry; a month before
 * it is refused `month_not_billable`, in words.
 */
export function declarableMonths(
  licence: Pick<SdkLicence, 'state' | 'startsOn' | 'endsOn'>,
  statements: readonly Pick<SdkInvoice, 'kind' | 'month'>[],
  now: Date,
): string[] {
  if (licence.state === 'draft') return [];
  const declared = new Set(
    statements.filter((bill) => bill.kind === 'rev_share').map((bill) => bill.month),
  );
  const first = licence.startsOn.slice(0, 7);
  const lastEnded = previousMonth(sdkMonthOf(now));
  const last =
    licence.endsOn !== null && licence.endsOn.slice(0, 7) < lastEnded
      ? licence.endsOn.slice(0, 7)
      : lastEnded;
  const months: string[] = [];
  let month = last;
  while (month >= first && months.length < DECLARABLE_MONTHS) {
    if (!declared.has(month)) months.push(month);
    month = previousMonth(month);
  }
  return months;
}

export const DECLARATION_FIELDS = {
  month: 'month',
  gross: 'gross',
  currency: 'currency',
} as const;

const DECLARATION_SENTENCES: Readonly<Record<string, string>> = {
  month: 'Choose the month the gross was made in.',
  grossMinor:
    'Write the gross the engines made that month as an amount, like 12500.00 — zero if none.',
  currency: 'Write the currency as its three-letter code, like USD or GBP.',
};

/** The declaration form, read into the write body: the amount in the currency's minor units. */
export function parseDeclarationForm(form: FormData): Parsed<SdkRevShareDeclaration> {
  const text = (name: string): string => String(form.get(name) ?? '').trim();
  const currency = text(DECLARATION_FIELDS.currency).toUpperCase();
  const parsed = SdkRevShareDeclarationSchema.safeParse({
    month: text(DECLARATION_FIELDS.month),
    grossMinor: toMinor(text(DECLARATION_FIELDS.gross), currency),
    currency,
  });
  if (parsed.success) return { ok: true, data: parsed.data };
  const refusal = fromZod(parsed.error, CHECK_FIELDS);
  return {
    ...refusal,
    fieldErrors: onePerBox(
      refusal.fieldErrors.map((error) => ({
        code: error.code,
        path: error.path === 'grossMinor' ? DECLARATION_FIELDS.gross : error.path,
        message: DECLARATION_SENTENCES[error.path] ?? error.message,
      })),
    ),
  };
}

/* -------------------------------------------------------------- refusals */

/**
 * Every code this section has a sentence for: the module's own reasons, the
 * switch as `can()`'s `flag`, and the envelope codes a 400 or 503 carries
 * alone.
 */
export const SDK_REFUSALS: readonly string[] = [
  ...SDK_REJECTIONS.filter((reason) => reason !== 'switched_off'),
  'flag',
  'forbidden',
  'validation_failed',
  'service_unavailable',
  'unavailable',
];

export function sdkRefusalKey(code: string | undefined): string | undefined {
  if (code === undefined || !SDK_REFUSALS.includes(code)) return undefined;
  return `sdk.refusals.${code}`;
}

/* -------------------------------------------------------------- outcomes */

/** The closed list a redirect's `?done=` may carry, so a URL cannot put words on the page. */
export const SDK_OUTCOMES = ['revoked', 'declared', 'paid', 'payer'] as const;
export type SdkOutcome = (typeof SDK_OUTCOMES)[number];

export function sdkOutcomeOf(value: unknown): SdkOutcome | undefined {
  return typeof value === 'string' && (SDK_OUTCOMES as readonly string[]).includes(value)
    ? (value as SdkOutcome)
    : undefined;
}
