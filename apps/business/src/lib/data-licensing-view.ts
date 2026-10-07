/**
 * What the Data licensing section draws, decided from the contracts tables
 * the data licensing module asks (TASK-106r · `MON-3`; feature map §39 "Data
 * licensing": Enterprises "Request dataset / license"; ADR-165).
 *
 * Pure and free of `server-only`, so a unit test sweeps every rule here
 * against the table it restates.
 *
 * ## One node, on the read, with the writes drawn for those who hold billing
 *
 * P106d's routes ask two permissions (PRD §12 q1121): reading the catalogue,
 * the licences and the releases, and downloading one, ask
 * `permission.business.analytics`; requesting, accepting, withdrawing and
 * asking for the period's release ask `permission.billing.manage`. Unlike the
 * affiliate program (TASK-106p) the two halves are **one record**: every
 * write is taken on a licence or a dataset only the read can show. So the
 * node is drawn on the read, and each write is drawn where the member **also**
 * holds billing, with a sentence naming the permission otherwise. Billing
 * Only holds billing alone, so it can commit but read nothing here — it gets
 * no node, which is the API's split and is recorded as a question (q1145).
 *
 * ## A control is drawn only where the service would accept it
 *
 * - **Request** on a published dataset where this business holds no open
 *   licence to it (`already_licensed` is the partial unique index behind it).
 * - **Accept** and **Withdraw** where `dataLicenceLicenseeMoves` allows —
 *   the licence machine's licensee acts. Withdraw is never gated.
 * - **Get this period's release** where the licence is in force (the
 *   service's `dataLicenceInForce`, answered on the record as `inForce`).
 *
 * The `data_licensing` switch, `data_licensing.k_min` and the source are
 * asked by the service on the write alone, so they are worded refusals
 * rather than pre-judged (the P81b rule).
 */

import {
  DATA_LICENCE_OPEN_STATUSES,
  DATA_LICENSING_REJECTIONS,
  DataLicenceRequestSchema,
  IdSchema,
  dataLicenceLicenseeMoves,
  type DataFeedCadence,
  type DataLicence,
  type DataLicenceDelivery,
  type DataLicenceInvoice,
  type DataLicenceInvoiceStatus,
  type DataLicenceRequest,
  type DataLicenceStatus,
  type PermissionKey,
} from '@jeiger/contracts';

import { failure, fromZod, type ActionFailure } from '@/actions/action-result';

/* ------------------------------------------------------------ the routes */

export const DATA_LICENSING_SEGMENT = 'data-licensing';

/** Every `GET` under `…/datasets` and `…/data-licences` asks this, at the business. */
export const DATA_LICENSING_READ_PERMISSION =
  'permission.business.analytics' satisfies PermissionKey;
/** Requesting, accepting, withdrawing and asking for a release ask this, at the business. */
export const DATA_LICENSING_WRITE_PERMISSION = 'permission.billing.manage' satisfies PermissionKey;

const b = (businessId: string): string =>
  `/b/${encodeURIComponent(businessId)}/${DATA_LICENSING_SEGMENT}`;

export function dataLicensingPath(businessId: string): string {
  return b(businessId);
}

export function datasetPath(businessId: string, datasetId: string): string {
  return `${b(businessId)}/datasets/${encodeURIComponent(datasetId)}`;
}

export function licencePath(businessId: string, licenceId: string): string {
  return `${b(businessId)}/licences/${encodeURIComponent(licenceId)}`;
}

export function releasePath(businessId: string, licenceId: string, releaseId: string): string {
  return `${licencePath(businessId, licenceId)}/releases/${encodeURIComponent(releaseId)}`;
}

/** The dashboard's own CSV route (`app/api/data-licensing/release-csv`), which proxies the API's. */
export function releaseCsvHref(businessId: string, licenceId: string, releaseId: string): string {
  const query = new URLSearchParams({
    business: businessId,
    licence: licenceId,
    release: releaseId,
  });
  return `/api/data-licensing/release-csv?${query.toString()}`;
}

/* ------------------------------------------------------------ licences */

export const LICENCE_TONES: Readonly<
  Record<DataLicenceStatus, 'success' | 'warning' | 'danger' | 'neutral'>
> = {
  requested: 'warning',
  offered: 'warning',
  active: 'success',
  declined: 'danger',
  withdrawn: 'neutral',
  expired: 'neutral',
  terminated: 'danger',
};

/** The licence this business holds open on a dataset (one at most: the partial unique index). */
export function openLicenceOf(
  datasetId: string,
  licences: readonly DataLicence[],
): DataLicence | undefined {
  return licences.find(
    (licence) =>
      licence.datasetId === datasetId &&
      (DATA_LICENCE_OPEN_STATUSES as readonly DataLicenceStatus[]).includes(licence.status),
  );
}

/** Why Request is not drawn on a dataset, or `null` when it is. */
export type RequestWait = 'open_licence' | 'needs_billing';

export function requestWaitOf(
  open: DataLicence | undefined,
  mayCommit: boolean,
): RequestWait | null {
  if (open !== undefined) return 'open_licence';
  return mayCommit ? null : 'needs_billing';
}

/** Accept and Withdraw, where the machine lets a licensee take them and the member commits money. */
export function licenceMovesOf(
  status: DataLicenceStatus,
  mayCommit: boolean,
): readonly ('accept' | 'withdraw')[] {
  return mayCommit ? dataLicenceLicenseeMoves(status) : [];
}

/** Why "Get this period's release" is not drawn, or `null` when it is. */
export type ReleaseWait = 'not_in_force' | 'needs_billing';

export function releaseWaitOf(
  licence: Pick<DataLicence, 'inForce'>,
  mayCommit: boolean,
): ReleaseWait | null {
  if (!licence.inForce) return 'not_in_force';
  return mayCommit ? null : 'needs_billing';
}

/* ------------------------------------------------------------- the bill */

export const INVOICE_TONES: Readonly<
  Record<DataLicenceInvoiceStatus, 'success' | 'warning' | 'danger' | 'neutral'>
> = {
  pending: 'warning',
  paid: 'success',
  failed: 'danger',
  nothing_due: 'neutral',
};

/**
 * What is said beside "Get this period's release" about the bill (TASK-106t):
 * `past_due` while a failed invoice stops delivery (the licence's own
 * standing), else `payment_pending` while an invoice listed is still being
 * charged — the two refusals a release can meet for money (ADR-168 §2).
 */
export type BillingNotice = 'past_due' | 'payment_pending';

export function billingNoticeOf(
  licence: Pick<DataLicence, 'billingStatus'>,
  invoices: readonly Pick<DataLicenceInvoice, 'status'>[],
): BillingNotice | null {
  if (licence.billingStatus === 'past_due') return 'past_due';
  return invoices.some((invoice) => invoice.status === 'pending') ? 'payment_pending' : null;
}

/** Why an invoice failed, as a message key: no payer, no card, or the card's own decline code. */
export function invoiceErrorKey(code: string | null): string | undefined {
  if (code === null) return undefined;
  if (code === 'no_method' || code === 'no_billing_member') {
    return `dataLicensing.invoices.errors.${code}`;
  }
  return 'dataLicensing.invoices.errors.declined';
}

/**
 * Whether "Take over the bill" is drawn (`PUT …/payer`, PRD §12 q1163): only
 * on an active licence with a price, for a member who commits money — and
 * only with a saved card, which the API asks (`no_payment_method`), so a
 * member without one is sent to Billing instead.
 */
export type TakeOver = 'offer' | 'needs_card';

export function takeOverOf(
  licence: Pick<DataLicence, 'status' | 'priceMinor'>,
  mayCommit: boolean,
  hasCard: boolean,
): TakeOver | null {
  if (!mayCommit || licence.status !== 'active' || (licence.priceMinor ?? 0) === 0) return null;
  return hasCard ? 'offer' : 'needs_card';
}

/* ------------------------------------------------------------ delivery */

/**
 * One choice for how the data arrives: the request's `delivery` and `cadence`
 * are a pair the schema ties together (a feed has a cadence, an export none),
 * so the form offers the three valid pairs rather than two boxes that can
 * disagree.
 */
export const DELIVERY_CHOICES = ['export', 'feed_weekly', 'feed_monthly'] as const;
export type DeliveryChoice = (typeof DELIVERY_CHOICES)[number];

export function deliveryChoiceOf(
  delivery: DataLicenceDelivery,
  cadence: DataFeedCadence | null,
): DeliveryChoice {
  if (delivery === 'export') return 'export';
  return cadence === 'monthly' ? 'feed_monthly' : 'feed_weekly';
}

const DELIVERY_OF: Readonly<
  Record<DeliveryChoice, { delivery: DataLicenceDelivery; cadence: DataFeedCadence | null }>
> = {
  export: { delivery: 'export', cadence: null },
  feed_weekly: { delivery: 'feed', cadence: 'weekly' },
  feed_monthly: { delivery: 'feed', cadence: 'monthly' },
};

/** A release's period, for wording: an export's one, an ISO week, or a UTC month. */
export type PeriodParts =
  | { readonly kind: 'export' }
  | { readonly kind: 'week'; readonly year: number; readonly week: number }
  | { readonly kind: 'month'; readonly year: number; readonly month: number };

export function periodPartsOf(period: string): PeriodParts {
  const week = /^(\d{4})-W(\d{2})$/u.exec(period);
  if (week !== null) return { kind: 'week', year: Number(week[1]), week: Number(week[2]) };
  const month = /^(\d{4})-(\d{2})$/u.exec(period);
  if (month !== null) return { kind: 'month', year: Number(month[1]), month: Number(month[2]) };
  return { kind: 'export' };
}

/** The most rows the release page draws; the CSV holds them all. */
export const RELEASE_PAGE_ROWS = 200;

/* ------------------------------------------------------------ requesting */

export const REQUEST_FIELDS = {
  datasetId: 'datasetId',
  purpose: 'purpose',
  delivery: 'delivery',
} as const;

type Parsed<T> = { readonly ok: true; readonly data: T } | ActionFailure;

const CHECK_FIELDS = 'Check the highlighted field.';

/** One sentence per box, in place of zod's (the TASK-106g rule). */
const FIELD_SENTENCES: Readonly<Record<string, string>> = {
  purpose: 'Say what the data is for, in 10 to 2,000 characters.',
  delivery: 'Choose how the data should be delivered.',
  cadence: 'Choose how the data should be delivered.',
  datasetId: 'That dataset could not be found. Reload the page.',
};

/** The request form, read into the write body: the delivery choice becomes its pair. */
export function parseLicenceRequestForm(form: FormData): Parsed<DataLicenceRequest> {
  const text = (name: string): string => String(form.get(name) ?? '').trim();
  const choice = DELIVERY_CHOICES.find((value) => value === text(REQUEST_FIELDS.delivery));
  if (choice === undefined) {
    return failure(CHECK_FIELDS, {
      code: 'validation_failed',
      fieldErrors: [
        {
          path: REQUEST_FIELDS.delivery,
          code: 'invalid',
          message: FIELD_SENTENCES['delivery'] ?? '',
        },
      ],
    });
  }
  const parsed = DataLicenceRequestSchema.safeParse({
    datasetId: text(REQUEST_FIELDS.datasetId).toLowerCase(),
    purpose: text(REQUEST_FIELDS.purpose),
    ...DELIVERY_OF[choice],
  });
  if (parsed.success) return { ok: true, data: parsed.data };
  const refusal = fromZod(parsed.error, CHECK_FIELDS);
  return {
    ...refusal,
    fieldErrors: refusal.fieldErrors.map((error) => ({
      code: error.code,
      path: error.path === 'cadence' ? REQUEST_FIELDS.delivery : error.path,
      message: FIELD_SENTENCES[error.path] ?? error.message,
    })),
  };
}

/** Whether a form's id is one; the action refuses before it calls anything otherwise. */
export function isId(value: unknown): value is string {
  return typeof value === 'string' && IdSchema.safeParse(value).success;
}

/* -------------------------------------------------------------- refusals */

/**
 * Every code this section has a sentence for: the module's own reasons, the
 * switch as `can()`'s `flag`, and the envelope codes a 400 or 503 carries
 * alone.
 */
export const DATA_LICENSING_REFUSALS: readonly string[] = [
  ...DATA_LICENSING_REJECTIONS,
  'flag',
  'forbidden',
  'validation_failed',
  'service_unavailable',
  'unavailable',
];

export function dataLicensingRefusalKey(code: string | undefined): string | undefined {
  if (code === undefined || !DATA_LICENSING_REFUSALS.includes(code)) return undefined;
  return `dataLicensing.refusals.${code}`;
}

/* -------------------------------------------------------------- outcomes */

/** The closed list a redirect's `?done=` may carry, so a URL cannot put words on the page. */
export const DATA_LICENSING_OUTCOMES = [
  'requested',
  'accepted',
  'withdrawn',
  'released',
  'paid',
  'payer',
] as const;
export type DataLicensingOutcome = (typeof DATA_LICENSING_OUTCOMES)[number];

export function dataLicensingOutcomeOf(value: unknown): DataLicensingOutcome | undefined {
  return typeof value === 'string' && (DATA_LICENSING_OUTCOMES as readonly string[]).includes(value)
    ? (value as DataLicensingOutcome)
    : undefined;
}
