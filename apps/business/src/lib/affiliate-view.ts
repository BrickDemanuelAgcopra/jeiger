/**
 * What the two affiliate sections draw, decided from the contracts tables the
 * affiliates module asks (TASK-106p · `MON-4`; feature map §39 "Affiliate link
 * generation for businesses"; ADR-164).
 *
 * Pure and free of `server-only`, so a unit test sweeps every rule here
 * against the table it restates.
 *
 * ## Two sections, because the routes ask two permissions
 *
 * PRD §12 q1114 splits the dashboard routes: applying and reading what the
 * links **earned** ask `permission.billing.manage` (they commit and count the
 * business's money, the q1100 reasoning); making and disabling links and
 * reading the standing ask `permission.marketing.manage`. So there are two
 * nodes named after what each one's routes ask — **Affiliate program** and
 * **Affiliate links** — never one screen hiding half its controls (the
 * TASK-054 rule). An owner holds both and sees both.
 *
 * ## A control is drawn only where the service would accept it
 *
 * - **Apply** where the business holds no live partner (`already_partner` is
 *   the unique index behind it). The `affiliates` flag is asked on the write
 *   alone, with the country the form names, so the button is drawn and the
 *   write answers (the P81b rule).
 * - **Make a link** where the partner is `active` with a contract in force
 *   (`partnerContractInForce`, the service's own check under its lock);
 *   otherwise a sentence says which of the two is missing.
 * - **Disable** where the link is not disabled already. Never gated: a switch
 *   turned off must not trap a partner's links live.
 */

import {
  AFFILIATE_REJECTIONS,
  AffiliateApplicationSchema,
  IdSchema,
  partnerContractInForce,
  type AffiliateApplication,
  type AffiliateConversionState,
  type AffiliatePayoutStatus,
  type PayoutAccount,
  type BusinessAffiliate,
  type PartnerState,
  type PermissionKey,
} from '@jeiger/contracts';

import { failure, fromZod, type ActionFailure } from '@/actions/action-result';

/* ------------------------------------------------------------ the routes */

export const AFFILIATE_PROGRAM_SEGMENT = 'affiliate';
export const AFFILIATE_LINKS_SEGMENT = 'affiliate-links';

/** `POST …/affiliate` and `GET …/affiliate-conversions` ask this, at the business. */
export const AFFILIATE_PROGRAM_PERMISSION = 'permission.billing.manage' satisfies PermissionKey;
/** `GET …/affiliate` and every `…/affiliate-links` route ask this, at the business. */
export const AFFILIATE_LINKS_PERMISSION = 'permission.marketing.manage' satisfies PermissionKey;

export function affiliateProgramPath(businessId: string): string {
  return `/b/${encodeURIComponent(businessId)}/${AFFILIATE_PROGRAM_SEGMENT}`;
}

export function affiliateLinksPath(businessId: string): string {
  return `/b/${encodeURIComponent(businessId)}/${AFFILIATE_LINKS_SEGMENT}`;
}

/* ----------------------------------------------------------- the partner */

export const PARTNER_TONES: Readonly<
  Record<PartnerState, 'success' | 'warning' | 'danger' | 'neutral'>
> = {
  pending: 'warning',
  active: 'success',
  suspended: 'danger',
  terminated: 'neutral',
};

/** Whether this business may apply: it holds no live partner (a terminated one is not live). */
export function mayApply(partner: BusinessAffiliate['partner']): boolean {
  return partner === null;
}

/**
 * Why links cannot be made now, or `null` when they can — the service's own
 * order: an active partner first, then a contract in force at `now`.
 */
export type LinkWait = 'not_partner' | 'pending' | 'suspended' | 'no_contract';

export function linkWaitOf(partner: BusinessAffiliate['partner'], now: Date): LinkWait | null {
  if (partner === null) return 'not_partner';
  if (partner.state === 'pending') return 'pending';
  if (partner.state !== 'active') return 'suspended';
  const contract = partner.contract;
  if (
    contract === null ||
    !partnerContractInForce(
      {
        state: contract.state,
        startsAt: new Date(contract.startsAt),
        endsAt: contract.endsAt === null ? null : new Date(contract.endsAt),
      },
      now,
    )
  ) {
    return 'no_contract';
  }
  return null;
}

export const CONVERSION_TONES: Readonly<
  Record<AffiliateConversionState, 'success' | 'danger' | 'neutral'>
> = {
  attributed: 'success',
  refused: 'danger',
  reversed: 'neutral',
};

/* --------------------------------------------------------------- payouts */

export const PAYOUT_TONES: Readonly<
  Record<AffiliatePayoutStatus, 'success' | 'warning' | 'danger'>
> = { pending: 'warning', paid: 'success', failed: 'danger' };

/**
 * Why nothing is being paid, said above the balances (TASK-106u; ADR-167 §2):
 * JEIGER has not set when commission is paid (`hold_days` unset), or this
 * business has no Connect account able to receive it — the payout fails
 * `no_payout_account` then, and waits.
 */
export type PayoutWait = 'not_scheduled' | 'no_account' | null;

export function payoutWaitOf(
  holdDays: number | null,
  account: Pick<PayoutAccount, 'payoutsEnabled'> | undefined,
): PayoutWait {
  if (holdDays === null) return 'not_scheduled';
  if (account?.payoutsEnabled !== true) return 'no_account';
  return null;
}

/** Why a payout failed, as a message key: no account, a partner not active, else Stripe's words. */
export function payoutErrorKey(lastError: string | null): string | undefined {
  if (lastError === null) return undefined;
  if (lastError === 'no_payout_account' || lastError === 'partner_not_active') {
    return `affiliate.payouts.errors.${lastError}`;
  }
  return 'affiliate.payouts.errors.other';
}

/* -------------------------------------------------------------- applying */

export const APPLY_FIELDS = { name: 'name', country: 'country', website: 'website' } as const;

type Parsed<T> = { readonly ok: true; readonly data: T } | ActionFailure;

const CHECK_FIELDS = 'Check the highlighted field.';

/** One sentence per box, in place of zod's (the TASK-106g rule). */
const FIELD_SENTENCES: Readonly<Record<string, string>> = {
  name: 'Enter the name the program will know this business by.',
  country: 'Enter a two-letter country code, like GB.',
  website: 'Enter a full https:// address, or leave it empty.',
  label: 'A label is at most 80 characters.',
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

/** The application form, read into the write body: an empty website is `null`. */
export function parseApplicationForm(form: FormData): Parsed<AffiliateApplication> {
  const text = (name: string): string => String(form.get(name) ?? '').trim();
  const website = text(APPLY_FIELDS.website);
  const parsed = AffiliateApplicationSchema.safeParse({
    name: text(APPLY_FIELDS.name),
    country: text(APPLY_FIELDS.country).toUpperCase(),
    website: website.length === 0 ? null : website,
  });
  return parsed.success
    ? { ok: true, data: parsed.data }
    : worded(fromZod(parsed.error, CHECK_FIELDS));
}

/** A label box: empty is `null`, anything over 80 characters is named. */
export function parseLabel(value: unknown): Parsed<string | null> {
  const label = String(value ?? '').trim();
  if (label.length === 0) return { ok: true, data: null };
  if (label.length > 80) {
    return failure(CHECK_FIELDS, {
      code: 'validation_failed',
      fieldErrors: [{ path: 'label', code: 'too_big', message: FIELD_SENTENCES['label'] ?? '' }],
    });
  }
  return { ok: true, data: label };
}

/* ------------------------------------------------- finding what to link */

/**
 * What somebody pasted into "Find what to link": a JEIGER address or an id.
 *
 * - `/products/<id>` is a product (the path a sponsored unit and the API's
 *   `affiliateTargetPath` use);
 * - `/businesses/<id>` and `/biz/<id or slug>` are a listing (a venue);
 * - a bare id may be either, so the page asks the listing first and then the
 *   product.
 *
 * No product page on the web carries its id (the masonry opens a product on
 * its listing's products tab, anchored by slug), so the page answers a
 * listing with its products to pick from — nobody has to find an id.
 */
export type FindQuery =
  | { readonly kind: 'product'; readonly id: string }
  | { readonly kind: 'venue'; readonly idOrSlug: string }
  | { readonly kind: 'either'; readonly id: string };

const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,118}[a-z0-9])?$/u;

export function findQueryOf(raw: unknown): FindQuery | null {
  if (typeof raw !== 'string') return null;
  const text = raw.trim();
  if (text.length === 0 || text.length > 500) return null;
  if (IdSchema.safeParse(text.toLowerCase()).success) {
    return { kind: 'either', id: text.toLowerCase() };
  }

  let path: string;
  try {
    // An address on any origin is read for its path alone; a bare path is read as one.
    path = new URL(text, 'https://jeiger.invalid').pathname;
  } catch {
    return null;
  }
  const [first, second] = path.split('/').filter((segment) => segment.length > 0);
  if (first === undefined || second === undefined) return null;
  const segment = decodeURIComponent(second).toLowerCase();
  if (first === 'products' && IdSchema.safeParse(segment).success) {
    return { kind: 'product', id: segment };
  }
  if (first === 'businesses' && IdSchema.safeParse(segment).success) {
    return { kind: 'venue', idOrSlug: segment };
  }
  if (first === 'biz' && (IdSchema.safeParse(segment).success || SLUG.test(segment))) {
    return { kind: 'venue', idOrSlug: segment };
  }
  return null;
}

/* -------------------------------------------------------------- refusals */

/**
 * Every code these sections have a sentence for: the affiliates module's own
 * reasons, the program's switch as `can()`'s `flag`, and the envelope codes a
 * 400 or 503 carries alone.
 */
export const AFFILIATE_REFUSALS: readonly string[] = [
  ...AFFILIATE_REJECTIONS,
  'flag',
  'forbidden',
  'validation_failed',
  'service_unavailable',
  'unavailable',
];

export function affiliateRefusalKey(code: string | undefined): string | undefined {
  if (code === undefined || !AFFILIATE_REFUSALS.includes(code)) return undefined;
  return `affiliate.refusals.${code}`;
}

/* -------------------------------------------------------------- outcomes */

/** The closed list a redirect's `?done=` may carry, so a URL cannot put words on the page. */
export const AFFILIATE_OUTCOMES = ['applied', 'linked', 'disabled'] as const;
export type AffiliateOutcome = (typeof AFFILIATE_OUTCOMES)[number];

export function affiliateOutcomeOf(value: unknown): AffiliateOutcome | undefined {
  return typeof value === 'string' && (AFFILIATE_OUTCOMES as readonly string[]).includes(value)
    ? (value as AffiliateOutcome)
    : undefined;
}
