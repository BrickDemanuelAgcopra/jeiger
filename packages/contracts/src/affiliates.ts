/**
 * The partner registry and affiliate attribution (TASK-106c · `MON-4`
 * "partnerships/affiliates"; feature map §39 "Partnerships & affiliates (brand
 * partnerships, affiliate links on products/venues, co-marketing)": "Affiliate
 * link generation for businesses" · "Partner registry, affiliate program
 * (commission rules, tracking codes, cookie windows), payouts, fraud checks").
 *
 * Four things live here because a property test can hold them still:
 *
 * - a partner's machine and a contract's machine;
 * - the tracking code (a CSPRNG value over an alphabet without look-alikes);
 * - **the attribution rule** — {@link affiliateVerdictOf}: of the clicks a
 *   buyer claimed, the **last** one whose link covers the thing bought and
 *   whose cookie window holds the purchase instant
 *   (`clickedAt ≤ occurredAt < expiresAt`) is decisive; it is then refused, not
 *   replaced, when its partner is not active, when the buyer is the partner
 *   (self-referral) or when the purchase followed the click too fast;
 * - the commission: the `affiliate_commission` `fee_schedule` row resolved with
 *   the partner as `partner_id`, **fixed on the conversion** and capped at the
 *   amount (the TASK-106a engine, {@link referralCommissionOf}), accrued and
 *   reversed by append-only entries.
 *
 * No number here is a rate. The rate is a `fee_schedule` row (`MON-1`), which
 * ships empty: an unpriced partner earns nothing (PRD §12 q1110).
 */

import { z } from 'zod';

import { referralCommissionOf, ReferralFeeTermsSchema } from './certified-partners.js';
import { OrderingProviderKeySchema } from './menus.js';
import {
  CountryCodeSchema,
  CurrencyCodeSchema,
  IdSchema,
  IsoDateTimeSchema,
  MinorUnitsSchema,
} from './primitives.js';

const DAY_MS = 86_400_000;

/*
 * ---------------------------------------------------------------------------
 * Partners
 * ---------------------------------------------------------------------------
 */

/**
 * Feature map §39 names brand partnerships, affiliates and (in the commissions
 * row) integration partners such as ordering providers. All three share the
 * registry `fee_schedule.partner_id` points at (PRD §12 q788); only an
 * `affiliate` or a `brand` carries affiliate links (q1108).
 */
export const PARTNER_KINDS = ['affiliate', 'brand', 'integration'] as const;
export const PartnerKindSchema = z.enum(PARTNER_KINDS);
export type PartnerKind = z.infer<typeof PartnerKindSchema>;

/** The kinds that may hold affiliate links. */
export const LINKING_PARTNER_KINDS: readonly PartnerKind[] = ['affiliate', 'brand'];

/**
 * `pending` → `active` ⇄ `suspended`, and `terminated` from any of them. A
 * partner applies or is registered `pending`; only an administrator activates.
 * Only an `active` partner's links take clicks and earn.
 */
export const PARTNER_STATES = ['pending', 'active', 'suspended', 'terminated'] as const;
export const PartnerStateSchema = z.enum(PARTNER_STATES);
export type PartnerState = z.infer<typeof PartnerStateSchema>;

export const PARTNER_ACTIONS = ['activate', 'suspend', 'reinstate', 'terminate'] as const;
export const PartnerActionSchema = z.enum(PARTNER_ACTIONS);
export type PartnerAction = z.infer<typeof PartnerActionSchema>;

const PARTNER_TRANSITIONS: Readonly<
  Record<PartnerState, Partial<Record<PartnerAction, PartnerState>>>
> = {
  pending: { activate: 'active', terminate: 'terminated' },
  active: { suspend: 'suspended', terminate: 'terminated' },
  suspended: { reinstate: 'active', terminate: 'terminated' },
  terminated: {},
};

/** The state an action moves a partner to, or `null` when it is not allowed from there. */
export function partnerTransition(from: PartnerState, action: PartnerAction): PartnerState | null {
  return PARTNER_TRANSITIONS[from][action] ?? null;
}

/**
 * The actions that must carry a reason: suspending or terminating stops a
 * partner's clicks and attribution at once, and the partner is told why.
 * Moved from the service's literal at TASK-106l so the console draws the
 * reason box from the same list the service refuses on.
 */
export const PARTNER_ACTIONS_NEEDING_REASON: readonly PartnerAction[] = ['suspend', 'terminate'];

export function partnerActionNeedsReason(action: PartnerAction): boolean {
  return PARTNER_ACTIONS_NEEDING_REASON.includes(action);
}

/** An absolute `https:` URL: a partner's site, shown to the people who review it. */
const HttpsUrlSchema = z.url({ protocol: /^https$/u, hostname: z.regexes.domain }).max(500);

/**
 * What an administrator registers. A partner may **be** a business (it then
 * links and earns from that business's dashboard) or **be** one account (an
 * individual affiliate); either names who a self-referral is (q1111).
 */
export const PartnerInputSchema = z
  .object({
    kind: PartnerKindSchema,
    name: z.string().trim().min(1).max(120),
    country: CountryCodeSchema,
    businessId: IdSchema.nullable(),
    userId: IdSchema.nullable(),
    website: HttpsUrlSchema.nullable(),
    notes: z.string().trim().max(2000).nullable(),
    /**
     * TASK-106i · the ordering provider an `integration` partner **is** (PRD
     * §12 q882): its statements reconcile that provider's claims, and its id
     * prices them as `fee_schedule.partner_id`. Only an integration names one,
     * and one live partner per provider.
     */
    orderingProvider: OrderingProviderKeySchema.nullable().optional(),
  })
  .strict();
export type PartnerInput = z.infer<typeof PartnerInputSchema>;

/** An update replaces the descriptive fields; the kind and who the partner is never change. */
export const PartnerUpdateSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    website: HttpsUrlSchema.nullable(),
    notes: z.string().trim().max(2000).nullable(),
    /** Absent keeps it; `null` clears it (TASK-106i). */
    orderingProvider: OrderingProviderKeySchema.nullable().optional(),
  })
  .strict();
export type PartnerUpdate = z.infer<typeof PartnerUpdateSchema>;

export const PartnerTransitionSchema = z
  .object({ action: PartnerActionSchema, reason: z.string().trim().min(1).max(1000).nullable() })
  .strict();
export type PartnerTransition = z.infer<typeof PartnerTransitionSchema>;

/** A business asking to become an affiliate from its dashboard (feature map §39). */
export const AffiliateApplicationSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    /** Where the partner is paid and taxed; a listing can have locations in several. */
    country: CountryCodeSchema,
    website: HttpsUrlSchema.nullable(),
  })
  .strict();
export type AffiliateApplication = z.infer<typeof AffiliateApplicationSchema>;

/**
 * The affiliate program's refusals (moved from the API at TASK-106p, the
 * `PARTNER_REJECTIONS` precedent, so the dashboard words every one from a
 * swept table). `not_found` and `unknown_code` reach the wire as 404,
 * `invalid` and `unknown_target` as 400, `switched_off` as `can()`'s `flag`
 * (403), and every other reason as a 409 carrying it.
 */
export const AFFILIATE_REJECTIONS = [
  'not_found',
  'invalid',
  'invalid_transition',
  'switched_off',
  /** A business or an account that is already a live partner. */
  'already_partner',
  /** An `integration` partner carries no links. */
  'not_linking',
  /** The partner is not `active`, or no contract is in force. */
  'not_active',
  /** A link to the partner's own product or venue. */
  'own_target',
  /** No such public product or published listing. */
  'unknown_target',
  /**
   * Following a link: no such code, a disabled link, or a partner or contract
   * that is not active — one reason, so a code cannot be probed for which.
   */
  'unknown_code',
  /** TASK-106i · another live partner already is that ordering provider. */
  'ordering_provider_taken',
  /** TASK-106i · only a `failed` payout is retried by hand. */
  'not_retryable',
] as const;
export type AffiliateRejection = (typeof AFFILIATE_REJECTIONS)[number];

/*
 * ---------------------------------------------------------------------------
 * Contracts
 * ---------------------------------------------------------------------------
 */

/**
 * `draft` → `active` → `ended`. At most one contract per partner is `active`;
 * activating a second ends the first. A contract states the cookie window a
 * click is given and the dates it governs; the **rate is not on it** — it is
 * the `affiliate_commission` `fee_schedule` row keyed on the partner (`MON-1`).
 */
export const PARTNER_CONTRACT_STATES = ['draft', 'active', 'ended'] as const;
export const PartnerContractStateSchema = z.enum(PARTNER_CONTRACT_STATES);
export type PartnerContractState = z.infer<typeof PartnerContractStateSchema>;

export const PARTNER_CONTRACT_ACTIONS = ['activate', 'end'] as const;
export const PartnerContractActionSchema = z.enum(PARTNER_CONTRACT_ACTIONS);
export type PartnerContractAction = z.infer<typeof PartnerContractActionSchema>;

const CONTRACT_TRANSITIONS: Readonly<
  Record<PartnerContractState, Partial<Record<PartnerContractAction, PartnerContractState>>>
> = {
  draft: { activate: 'active', end: 'ended' },
  active: { end: 'ended' },
  ended: {},
};

export function partnerContractTransition(
  from: PartnerContractState,
  action: PartnerContractAction,
): PartnerContractState | null {
  return CONTRACT_TRANSITIONS[from][action] ?? null;
}

/** The attribution model. One today; stored on the contract so a second is a value, not a migration. */
export const AFFILIATE_ATTRIBUTION_MODELS = ['last_click'] as const;
export const AffiliateAttributionModelSchema = z.enum(AFFILIATE_ATTRIBUTION_MODELS);
export type AffiliateAttributionModel = z.infer<typeof AffiliateAttributionModelSchema>;

/** Bounds on a cookie window: a day to a quarter (q1109). */
export const AFFILIATE_COOKIE_WINDOW_MIN_DAYS = 1;
export const AFFILIATE_COOKIE_WINDOW_MAX_DAYS = 90;

export const PartnerContractInputSchema = z
  .object({
    startsAt: IsoDateTimeSchema,
    endsAt: IsoDateTimeSchema.nullable(),
    cookieWindowDays: z
      .int()
      .min(AFFILIATE_COOKIE_WINDOW_MIN_DAYS)
      .max(AFFILIATE_COOKIE_WINDOW_MAX_DAYS),
    attributionModel: AffiliateAttributionModelSchema,
    terms: z.string().trim().max(4000).nullable(),
  })
  .strict()
  .refine(
    (input) => input.endsAt === null || Date.parse(input.endsAt) > Date.parse(input.startsAt),
    {
      message: 'A contract ends after it starts.',
      path: ['endsAt'],
    },
  );
export type PartnerContractInput = z.infer<typeof PartnerContractInputSchema>;

export const PartnerContractTransitionSchema = z
  .object({ action: PartnerContractActionSchema })
  .strict();
export type PartnerContractTransition = z.infer<typeof PartnerContractTransitionSchema>;

export const PartnerContractSchema = z
  .object({
    id: IdSchema,
    partnerId: IdSchema,
    state: PartnerContractStateSchema,
    startsAt: IsoDateTimeSchema,
    endsAt: IsoDateTimeSchema.nullable(),
    cookieWindowDays: z.int(),
    attributionModel: AffiliateAttributionModelSchema,
    terms: z.string().nullable(),
    activatedAt: IsoDateTimeSchema.nullable(),
    endedAt: IsoDateTimeSchema.nullable(),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type PartnerContract = z.infer<typeof PartnerContractSchema>;

/**
 * Whether a contract governs new clicks at `at`: `active`, started, and not
 * past its end date. A contract that has ended still governs the clicks it
 * gave a window to — that window was fixed on the click.
 */
export function partnerContractInForce(
  contract: {
    readonly state: PartnerContractState;
    readonly startsAt: Date;
    readonly endsAt: Date | null;
  },
  at: Date,
): boolean {
  if (contract.state !== 'active') return false;
  if (at.getTime() < contract.startsAt.getTime()) return false;
  return contract.endsAt === null || at.getTime() < contract.endsAt.getTime();
}

export const PartnerSchema = z
  .object({
    id: IdSchema,
    kind: PartnerKindSchema,
    name: z.string(),
    country: CountryCodeSchema,
    businessId: IdSchema.nullable(),
    userId: IdSchema.nullable(),
    website: z.string().nullable(),
    notes: z.string().nullable(),
    state: PartnerStateSchema,
    stateReason: z.string().nullable(),
    /** The ordering provider an integration partner is (TASK-106i), else `null`. */
    orderingProvider: OrderingProviderKeySchema.nullable(),
    /** The contract in force now, if any. */
    contract: PartnerContractSchema.nullable(),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type Partner = z.infer<typeof PartnerSchema>;

export const PartnerListSchema = z
  .object({ items: z.array(PartnerSchema), nextAfter: IdSchema.nullable() })
  .strict();
export type PartnerList = z.infer<typeof PartnerListSchema>;

export const PartnerContractListSchema = z
  .object({ items: z.array(PartnerContractSchema) })
  .strict();
export type PartnerContractList = z.infer<typeof PartnerContractListSchema>;

/*
 * ---------------------------------------------------------------------------
 * Links and tracking codes
 * ---------------------------------------------------------------------------
 */

/**
 * A link points at a product (it covers purchases of that product) or at a
 * venue — a business listing — (it covers purchases of anything that business
 * sells). Feature map §39: "affiliate links on products/venues".
 */
export const AFFILIATE_TARGET_KINDS = ['product', 'venue'] as const;
export const AffiliateTargetKindSchema = z.enum(AFFILIATE_TARGET_KINDS);
export type AffiliateTargetKind = z.infer<typeof AffiliateTargetKindSchema>;

/** Thirty letters and digits with no look-alikes (no 0/O, 1/I/L, U). */
export const AFFILIATE_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
/** 30¹⁰ ≈ 5.9 × 10¹⁴ codes: unguessable at the click endpoint's throttle. */
export const AFFILIATE_CODE_LENGTH = 10;
export const AffiliateCodeSchema = z
  .string()
  .regex(new RegExp(`^[${AFFILIATE_CODE_ALPHABET}]{${AFFILIATE_CODE_LENGTH}}$`, 'u'));

/**
 * A tracking code from random bytes, one byte per character by rejection
 * sampling (bytes ≥ 240 are skipped, so every letter is equally likely).
 * `null` when the bytes ran out before the code was complete — the caller
 * draws again.
 */
export function affiliateCodeFromBytes(bytes: Uint8Array): string | null {
  const limit = Math.floor(256 / AFFILIATE_CODE_ALPHABET.length) * AFFILIATE_CODE_ALPHABET.length;
  let code = '';
  for (const byte of bytes) {
    if (byte >= limit) continue;
    code += AFFILIATE_CODE_ALPHABET[byte % AFFILIATE_CODE_ALPHABET.length];
    if (code.length === AFFILIATE_CODE_LENGTH) return code;
  }
  return null;
}

/** A code as somebody typed or pasted it — any case, spaces or dashes — or `null` when it cannot be one. */
export function normalizeAffiliateCode(input: string): string | null {
  const cleaned = input.replace(/[\s-]/gu, '').toUpperCase();
  return AffiliateCodeSchema.safeParse(cleaned).success ? cleaned : null;
}

/**
 * The consumer web's path a tracking code is followed at (TASK-106p). A
 * contract between three things that never import each other: the API, which
 * answers a link's absolute {@link AffiliateLinkSchema} `url` on
 * `notification.web_base_url`; the web route that records the click and keeps
 * its id until sign-in; and the phone's `app/a/[code].tsx` (TASK-106s).
 */
export const AFFILIATE_LINK_PATH_PREFIX = '/a';

/** `/a/<code>`, from a minted code only — a path is never built from arbitrary text. */
export function affiliateLinkPath(code: string): string {
  if (!AffiliateCodeSchema.safeParse(code).success) {
    throw new TypeError('An affiliate link is built from a minted code only.');
  }
  return `${AFFILIATE_LINK_PATH_PREFIX}/${code}`;
}

/** The absolute link a partner shares, on the consumer origin (`notification.web_base_url`). */
export function affiliateLinkUrl(webBaseUrl: string, code: string): string {
  const url = new URL(affiliateLinkPath(code), webBaseUrl);
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new TypeError('notification.web_base_url must be an http(s) origin.');
  }
  return url.toString();
}

/**
 * Where a followed link lands on the consumer web: the public
 * `/products/:id` and `/businesses/:id` paths, each of which moves the visitor
 * on to the listing (the sponsored unit's destinations, `adDestinationOf`).
 */
export function affiliateTargetPath(target: {
  readonly targetKind: AffiliateTargetKind;
  readonly targetId: string;
}): string {
  if (!IdSchema.safeParse(target.targetId).success) {
    throw new TypeError('An affiliate target is a uuid.');
  }
  return target.targetKind === 'product'
    ? `/products/${target.targetId}`
    : `/businesses/${target.targetId}`;
}

export const AffiliateLinkInputSchema = z
  .object({
    targetKind: AffiliateTargetKindSchema,
    targetId: IdSchema,
    label: z.string().trim().min(1).max(80).nullable(),
  })
  .strict();
export type AffiliateLinkInput = z.infer<typeof AffiliateLinkInputSchema>;

export const AffiliateLinkSchema = z
  .object({
    id: IdSchema,
    partnerId: IdSchema,
    code: AffiliateCodeSchema,
    targetKind: AffiliateTargetKindSchema,
    targetId: IdSchema,
    /** The business the target belongs to. */
    businessId: IdSchema,
    label: z.string().nullable(),
    /**
     * The absolute URL the partner shares ({@link affiliateLinkUrl}). Answered
     * by the API rather than built by a dashboard, because the consumer origin
     * is a config row (`notification.web_base_url`) — the booking link's
     * reasoning (`BookingLinkSchema.url`).
     */
    url: z.url(),
    createdAt: IsoDateTimeSchema,
    disabledAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type AffiliateLink = z.infer<typeof AffiliateLinkSchema>;

export const AffiliateLinkListSchema = z
  .object({ items: z.array(AffiliateLinkSchema), nextAfter: IdSchema.nullable() })
  .strict();
export type AffiliateLinkList = z.infer<typeof AffiliateLinkListSchema>;

/*
 * ---------------------------------------------------------------------------
 * Clicks
 * ---------------------------------------------------------------------------
 */

/** Where a click was followed from — reporting only, never a rule. */
export const AFFILIATE_CLICK_SURFACES = ['web', 'phone', 'email', 'other'] as const;
export const AffiliateClickSurfaceSchema = z.enum(AFFILIATE_CLICK_SURFACES);
export type AffiliateClickSurface = z.infer<typeof AffiliateClickSurfaceSchema>;

/**
 * Why a recorded click can never be credited. It is answered exactly as a good
 * click is (q1112): telling a fraudster which clicks count is the tool they lack.
 *
 * - `velocity` — more clicks on the link from one network this hour than
 *   `affiliates.click_velocity_per_hour` allows (or the counter was unreachable:
 *   the rule fails closed);
 * - `self_referral` — the account that claimed it is the partner.
 */
export const AFFILIATE_CLICK_INVALID_REASONS = ['velocity', 'self_referral'] as const;
export const AffiliateClickInvalidReasonSchema = z.enum(AFFILIATE_CLICK_INVALID_REASONS);
export type AffiliateClickInvalidReason = z.infer<typeof AffiliateClickInvalidReasonSchema>;

export const AffiliateClickInputSchema = z
  .object({ code: z.string().trim().min(1).max(40), surface: AffiliateClickSurfaceSchema })
  .strict();
export type AffiliateClickInput = z.infer<typeof AffiliateClickInputSchema>;

/**
 * What following a link answers: where it goes and the click's id, which the
 * client keeps (an `HttpOnly` cookie on the web, the secure store on the
 * phone) until the visitor is signed in and claims it — that is the cookie
 * window.
 */
export const AffiliateClickSchema = z
  .object({
    clickId: IdSchema,
    targetKind: AffiliateTargetKindSchema,
    targetId: IdSchema,
    expiresAt: IsoDateTimeSchema,
  })
  .strict();
export type AffiliateClick = z.infer<typeof AffiliateClickSchema>;

/** The instant a click's cookie window closes: `clickedAt` plus whole days. */
export function affiliateClickExpiresAt(clickedAt: Date, cookieWindowDays: number): Date {
  if (
    !Number.isInteger(cookieWindowDays) ||
    cookieWindowDays < AFFILIATE_COOKIE_WINDOW_MIN_DAYS ||
    cookieWindowDays > AFFILIATE_COOKIE_WINDOW_MAX_DAYS
  ) {
    throw new RangeError(`A cookie window is a whole number of days, got ${cookieWindowDays}`);
  }
  return new Date(clickedAt.getTime() + cookieWindowDays * DAY_MS);
}

/*
 * The clicks a client keeps until sign-in (TASK-106p's cookie, moved here at
 * TASK-106s for the phone's secure store). Attribution picks the last valid
 * click **covering** the purchase (`affiliateVerdictOf`), so a client keeps
 * several — newest last, each until its own window closes — and a later link to
 * another product never erases an earlier one. Two copies of the cap or the
 * re-follow rule would keep different clicks on the two surfaces.
 */

/** The most clicks one client keeps; the oldest is dropped first. */
export const MAX_KEPT_AFFILIATE_CLICKS = 10;

export interface KeptAffiliateClick {
  readonly clickId: string;
  /** When the click's cookie window closes, in epoch milliseconds. */
  readonly expiresAt: number;
}

/** `<click id>.<expiry in epoch seconds>`, comma-separated. */
const KEPT_CLICK_ENTRY = /^([0-9a-f-]{36})\.(\d{1,12})$/u;

/** The kept clicks in a stored value, open windows only; anything unreadable is dropped. */
export function parseKeptAffiliateClicks(
  value: string | null | undefined,
  now: number,
): readonly KeptAffiliateClick[] {
  if (value === undefined || value === null || value.length === 0 || value.length > 2_000) {
    return [];
  }
  const kept: KeptAffiliateClick[] = [];
  for (const entry of value.split(',')) {
    const match = KEPT_CLICK_ENTRY.exec(entry);
    if (match === null) continue;
    const [, clickId = '', seconds = ''] = match;
    if (!IdSchema.safeParse(clickId).success) continue;
    const expiresAt = Number(seconds) * 1_000;
    if (expiresAt > now && !kept.some((click) => click.clickId === clickId)) {
      kept.push({ clickId, expiresAt });
    }
  }
  return kept.slice(-MAX_KEPT_AFFILIATE_CLICKS);
}

/** Add a click (moved to the end if already kept), dropping closed windows and the oldest past the cap. */
export function keepAffiliateClick(
  kept: readonly KeptAffiliateClick[],
  click: KeptAffiliateClick,
  now: number,
): readonly KeptAffiliateClick[] {
  // Whole seconds first, because that is what is stored: a window closing
  // within this second would otherwise be kept as an instant already past.
  const expiresAt = Math.floor(click.expiresAt / 1_000) * 1_000;
  if (!IdSchema.safeParse(click.clickId).success || !(expiresAt > now)) return kept;
  return [
    ...kept.filter((entry) => entry.clickId !== click.clickId && entry.expiresAt > now),
    { clickId: click.clickId, expiresAt },
  ].slice(-MAX_KEPT_AFFILIATE_CLICKS);
}

export function serializeKeptAffiliateClicks(kept: readonly KeptAffiliateClick[]): string {
  return kept.map((click) => `${click.clickId}.${Math.floor(click.expiresAt / 1_000)}`).join(',');
}

/**
 * Whether a claim (`POST /affiliate-clicks/:id/claim`) was answered, so the
 * kept id can be dropped. The route answers 204 whatever happened (the first
 * claim wins; a closed window or another's click changes nothing), and a 4xx
 * will not change on a retry; only no answer (`null`) or a 5xx keeps the id
 * for the next sign-in.
 */
export function affiliateClaimAnswered(status: number | null): boolean {
  return status !== null && status < 500;
}

/*
 * ---------------------------------------------------------------------------
 * Attribution
 * ---------------------------------------------------------------------------
 */

/** What can convert. Gifts first (a product, at a business); q1113 lists the rest. */
export const AFFILIATE_CONVERSION_SOURCES = ['gift'] as const;
export const AffiliateConversionSourceSchema = z.enum(AFFILIATE_CONVERSION_SOURCES);
export type AffiliateConversionSource = z.infer<typeof AffiliateConversionSourceSchema>;

/**
 * Why the decisive click earns nothing. A refused conversion is recorded (the
 * fraud review reads it) and owes nothing; it is never handed to an earlier
 * click — the last click decides, for better or worse.
 */
export const AFFILIATE_REFUSAL_REASONS = ['partner_inactive', 'self_referral', 'too_fast'] as const;
export const AffiliateRefusalReasonSchema = z.enum(AFFILIATE_REFUSAL_REASONS);
export type AffiliateRefusalReason = z.infer<typeof AffiliateRefusalReasonSchema>;

/** One click the buyer claimed, as the rule needs it. */
export interface AffiliateTouch {
  readonly clickId: string;
  readonly partnerId: string;
  readonly targetKind: AffiliateTargetKind;
  readonly targetId: string;
  readonly clickedAt: Date;
  readonly expiresAt: Date;
  readonly invalidReason: AffiliateClickInvalidReason | null;
}

/** What was bought, by whom, when. */
export interface AffiliateConversionSubject {
  readonly buyerUserId: string;
  readonly productId: string | null;
  readonly businessId: string;
  readonly occurredAt: Date;
}

/** Who a partner is, as the rule needs it. */
export interface AffiliatePartnerFacts {
  readonly state: PartnerState;
  readonly businessId: string | null;
  readonly userId: string | null;
}

/** A link covers a purchase of its product, or of anything its venue sells. */
export function touchTargets(
  touch: Pick<AffiliateTouch, 'targetKind' | 'targetId'>,
  subject: Pick<AffiliateConversionSubject, 'productId' | 'businessId'>,
): boolean {
  return touch.targetKind === 'product'
    ? subject.productId !== null && touch.targetId === subject.productId
    : touch.targetId === subject.businessId;
}

/** The cookie window: open at the click, closed at `expiresAt` (`clickedAt ≤ t < expiresAt`). */
export function touchWindowHolds(
  touch: Pick<AffiliateTouch, 'clickedAt' | 'expiresAt'>,
  at: Date,
): boolean {
  return touch.clickedAt.getTime() <= at.getTime() && at.getTime() < touch.expiresAt.getTime();
}

/**
 * **Last click.** Of the valid clicks that cover the purchase and whose window
 * holds its instant, the latest; a tie on the instant goes to the larger click
 * id, so the answer never depends on the order the rows were read in.
 */
export function lastClickOf(
  touches: readonly AffiliateTouch[],
  subject: AffiliateConversionSubject,
): AffiliateTouch | null {
  let best: AffiliateTouch | null = null;
  for (const touch of touches) {
    if (touch.invalidReason !== null) continue;
    if (!touchTargets(touch, subject) || !touchWindowHolds(touch, subject.occurredAt)) continue;
    if (
      best === null ||
      touch.clickedAt.getTime() > best.clickedAt.getTime() ||
      (touch.clickedAt.getTime() === best.clickedAt.getTime() && touch.clickId > best.clickId)
    ) {
      best = touch;
    }
  }
  return best;
}

/**
 * Whether the buyer is the partner: its own account, somebody holding a role
 * at the business it is, or a purchase from that business itself (a business
 * earning a commission on its own sale).
 */
export function isSelfReferral(
  partner: Pick<AffiliatePartnerFacts, 'businessId' | 'userId'>,
  buyer: { readonly userId: string; readonly businessScopes: readonly string[] },
  sellerBusinessId: string | null,
): boolean {
  if (partner.userId !== null && partner.userId === buyer.userId) return true;
  if (partner.businessId === null) return false;
  return (
    buyer.businessScopes.includes(partner.businessId) || sellerBusinessId === partner.businessId
  );
}

export type AffiliateVerdict =
  | { readonly kind: 'none' }
  | { readonly kind: 'attributed'; readonly touch: AffiliateTouch }
  | {
      readonly kind: 'refused';
      readonly touch: AffiliateTouch;
      readonly reason: AffiliateRefusalReason;
    };

/**
 * **The attribution rule.** `none` when no claimed click covers the purchase
 * inside its window; otherwise the last such click, refused — in this order —
 * when its partner is not `active` now, when the buyer is the partner, or when
 * the purchase came less than `minSecondsToConvert` after the click.
 */
export function affiliateVerdictOf(input: {
  readonly touches: readonly AffiliateTouch[];
  readonly subject: AffiliateConversionSubject;
  readonly partnerOf: (partnerId: string) => AffiliatePartnerFacts | undefined;
  readonly buyerBusinessScopes: readonly string[];
  readonly minSecondsToConvert: number;
}): AffiliateVerdict {
  const touch = lastClickOf(input.touches, input.subject);
  if (touch === null) return { kind: 'none' };
  const partner = input.partnerOf(touch.partnerId);
  if (partner?.state !== 'active') return { kind: 'refused', touch, reason: 'partner_inactive' };
  if (
    isSelfReferral(
      partner,
      { userId: input.subject.buyerUserId, businessScopes: input.buyerBusinessScopes },
      input.subject.businessId,
    )
  ) {
    return { kind: 'refused', touch, reason: 'self_referral' };
  }
  const elapsedMs = input.subject.occurredAt.getTime() - touch.clickedAt.getTime();
  if (elapsedMs < input.minSecondsToConvert * 1_000) {
    return { kind: 'refused', touch, reason: 'too_fast' };
  }
  return { kind: 'attributed', touch };
}

/*
 * ---------------------------------------------------------------------------
 * Conversions and the commission
 * ---------------------------------------------------------------------------
 */

/**
 * `attributed` earns; `refused` never does; `reversed` is an attributed
 * conversion whose purchase was refunded, cancelled or charged back — its
 * commission is reversed by an entry, never by editing one.
 */
export const AFFILIATE_CONVERSION_STATES = ['attributed', 'refused', 'reversed'] as const;
export const AffiliateConversionStateSchema = z.enum(AFFILIATE_CONVERSION_STATES);
export type AffiliateConversionState = z.infer<typeof AffiliateConversionStateSchema>;

export const AFFILIATE_ENTRY_KINDS = ['accrual', 'reversal'] as const;
export const AffiliateEntryKindSchema = z.enum(AFFILIATE_ENTRY_KINDS);
export type AffiliateEntryKind = z.infer<typeof AffiliateEntryKindSchema>;

/** The terms a resolved `affiliate_commission` row fixes on a conversion — the TASK-106a shape. */
export const AffiliateFeeTermsSchema = ReferralFeeTermsSchema;
export type AffiliateFeeTerms = z.infer<typeof AffiliateFeeTermsSchema>;

/**
 * What a conversion of `amountMinor` earns under `terms`: the row applied and
 * **capped at the amount** (a fixed fee or a `min` never pays an affiliate more
 * than the purchase brought in). No terms — the partner was unpriced when it
 * converted — earn nothing.
 */
export function affiliateCommissionOf(
  terms: AffiliateFeeTerms | null,
  amountMinor: number,
): number {
  return referralCommissionOf(terms, amountMinor).feeAmount;
}

/** The entries' net: accruals less reversals. */
export function affiliateNetOf(
  entries: readonly { readonly kind: AffiliateEntryKind; readonly amountMinor: number }[],
): number {
  return entries.reduce(
    (net, entry) => net + (entry.kind === 'accrual' ? entry.amountMinor : -entry.amountMinor),
    0,
  );
}

export const AffiliateEntrySchema = z
  .object({
    kind: AffiliateEntryKindSchema,
    amountMinor: MinorUnitsSchema,
    currency: CurrencyCodeSchema,
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type AffiliateEntry = z.infer<typeof AffiliateEntrySchema>;

/** A conversion as its partner sees it: never who bought. */
export const AffiliateConversionSchema = z
  .object({
    id: IdSchema,
    partnerId: IdSchema,
    linkId: IdSchema,
    source: AffiliateConversionSourceSchema,
    targetKind: AffiliateTargetKindSchema,
    productId: IdSchema.nullable(),
    businessId: IdSchema,
    region: CountryCodeSchema.nullable(),
    amountMinor: MinorUnitsSchema,
    currency: CurrencyCodeSchema,
    state: AffiliateConversionStateSchema,
    refusalReason: AffiliateRefusalReasonSchema.nullable(),
    /** The net commission the conversion earns now. */
    commissionMinor: MinorUnitsSchema,
    /** `false` when no `affiliate_commission` row priced the partner at the conversion. */
    priced: z.boolean(),
    clickedAt: IsoDateTimeSchema,
    occurredAt: IsoDateTimeSchema,
    entries: z.array(AffiliateEntrySchema),
  })
  .strict();
export type AffiliateConversion = z.infer<typeof AffiliateConversionSchema>;

/** The fraud review's view adds the purchase it came from and the buyer. */
export const AdminAffiliateConversionSchema = AffiliateConversionSchema.extend({
  sourceId: IdSchema,
  clickId: IdSchema,
  /** `null` once the buyer's account was erased. */
  buyerUserId: IdSchema.nullable(),
}).strict();
export type AdminAffiliateConversion = z.infer<typeof AdminAffiliateConversionSchema>;

export const AffiliateConversionListSchema = z
  .object({ items: z.array(AffiliateConversionSchema), nextAfter: IdSchema.nullable() })
  .strict();
export type AffiliateConversionList = z.infer<typeof AffiliateConversionListSchema>;

export const AdminAffiliateConversionListSchema = z
  .object({ items: z.array(AdminAffiliateConversionSchema), nextAfter: IdSchema.nullable() })
  .strict();
export type AdminAffiliateConversionList = z.infer<typeof AdminAffiliateConversionListSchema>;

/**
 * A business's own affiliate standing on its dashboard: the partner it is, if
 * any, without the administrators' notes.
 */
export const BusinessAffiliateSchema = z
  .object({ partner: PartnerSchema.omit({ notes: true }).strict().nullable() })
  .strict();
export type BusinessAffiliate = z.infer<typeof BusinessAffiliateSchema>;

/*
 * ---------------------------------------------------------------------------
 * Payouts (TASK-106i · ADR-167)
 * ---------------------------------------------------------------------------
 *
 * JEIGER pays a partner the net of its `affiliate_commission` entries over
 * Stripe Connect. A payout **claims entries**, one line per entry (`UNIQUE
 * (entry_id)`), never a date range — the TASK-106b rule — so an entry written
 * while a run reads lands on the next payout.
 *
 * {@link affiliatePayoutOf} decides, per partner and currency, over the
 * entries no payout has claimed yet:
 *
 * - an **accrual** is payable once it is `holdDays` old — the window in which
 *   the purchase can still be refunded, so commission is not paid on money
 *   that goes back;
 * - a **reversal** counts at once, whatever its age: a reversal of an accrual
 *   already paid out is **carried** against the next payout rather than
 *   clawed back from the partner's bank;
 * - the payout is made only when that net reaches the currency's minimum
 *   (`affiliates.payout_minimums`); otherwise nothing is claimed and the
 *   entries wait. A net at or below zero never pays.
 *
 * So over any history, what was paid plus the net still unclaimed equals the
 * net of every entry, and nothing is ever paid twice.
 */

/**
 * - `pending` — claimed, the transfer not yet made (or in flight);
 * - `paid` — Stripe accepted the transfer;
 * - `failed` — no payable Connect account, or Stripe refused: retried by the
 *   next run (and by hand), always with the same idempotency key.
 */
export const AFFILIATE_PAYOUT_STATUSES = ['pending', 'paid', 'failed'] as const;
export const AffiliatePayoutStatusSchema = z.enum(AFFILIATE_PAYOUT_STATUSES);
export type AffiliatePayoutStatus = z.infer<typeof AffiliatePayoutStatusSchema>;

/** Only a `failed` payout is retried by hand (`not_retryable` otherwise). */
export function affiliatePayoutRetryable(status: AffiliatePayoutStatus): boolean {
  return status === 'failed';
}

/** One unclaimed entry, as the decision reads it. */
export interface AffiliatePayoutCandidate {
  readonly id: string;
  readonly kind: AffiliateEntryKind;
  readonly amountMinor: number;
  readonly createdAt: Date;
}

export interface AffiliatePayoutRules {
  /** Whole days an accrual waits before it is payable; `>= 0`. */
  readonly holdDays: number;
  /** The least a payout in this currency may be; `>= 1`. */
  readonly minimumMinor: number;
}

export interface AffiliatePayoutDecision {
  /** The entries the payout claims, in the order given. */
  readonly entryIds: readonly string[];
  /** Accruals claimed less reversals claimed — `>= minimumMinor`. */
  readonly amountMinor: number;
}

/** Whether an accrual written at `createdAt` is past its hold at `now`. */
export function affiliateAccrualMatured(createdAt: Date, holdDays: number, now: Date): boolean {
  return createdAt.getTime() + holdDays * DAY_MS <= now.getTime();
}

/**
 * The payout one partner is owed in one currency now, or `null` when nothing
 * is to be paid. Pure; the property tests hold it still.
 */
export function affiliatePayoutOf(
  candidates: readonly AffiliatePayoutCandidate[],
  rules: AffiliatePayoutRules,
  now: Date,
): AffiliatePayoutDecision | null {
  if (
    !Number.isSafeInteger(rules.holdDays) ||
    rules.holdDays < 0 ||
    !Number.isSafeInteger(rules.minimumMinor) ||
    rules.minimumMinor < 1
  ) {
    throw new RangeError(
      `A payout needs holdDays >= 0 and minimumMinor >= 1; got ${rules.holdDays}, ${rules.minimumMinor}`,
    );
  }
  const claimed = candidates.filter(
    (entry) =>
      entry.kind === 'reversal' || affiliateAccrualMatured(entry.createdAt, rules.holdDays, now),
  );
  const amountMinor = affiliateNetOf(claimed);
  if (amountMinor < rules.minimumMinor) return null;
  return { entryIds: claimed.map((entry) => entry.id), amountMinor };
}

/**
 * What a partner's unclaimed entries come to in one currency: what is payable
 * now (matured accruals less every reversal — negative when reversals are
 * being carried) and what is still inside its hold.
 */
export function affiliateBalanceOf(
  candidates: readonly AffiliatePayoutCandidate[],
  holdDays: number | null,
  now: Date,
): { readonly payableMinor: number; readonly holdingMinor: number } {
  let payableMinor = 0;
  let holdingMinor = 0;
  for (const entry of candidates) {
    if (entry.kind === 'reversal') payableMinor -= entry.amountMinor;
    else if (holdDays !== null && affiliateAccrualMatured(entry.createdAt, holdDays, now)) {
      payableMinor += entry.amountMinor;
    } else holdingMinor += entry.amountMinor;
  }
  return { payableMinor, holdingMinor };
}

export const AffiliatePayoutLineSchema = z
  .object({
    conversionId: IdSchema,
    kind: AffiliateEntryKindSchema,
    amountMinor: MinorUnitsSchema.positive(),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type AffiliatePayoutLine = z.infer<typeof AffiliatePayoutLineSchema>;

export const AffiliatePayoutSchema = z
  .object({
    id: IdSchema,
    partnerId: IdSchema,
    currency: CurrencyCodeSchema,
    amountMinor: MinorUnitsSchema.positive(),
    status: AffiliatePayoutStatusSchema,
    attempts: z.int().min(0),
    /** Why the last attempt failed: `no_payout_account`, or Stripe's message. */
    lastError: z.string().nullable(),
    createdAt: IsoDateTimeSchema,
    paidAt: IsoDateTimeSchema.nullable(),
    lines: z.array(AffiliatePayoutLineSchema),
  })
  .strict();
export type AffiliatePayout = z.infer<typeof AffiliatePayoutSchema>;

export const AffiliatePayoutListSchema = z
  .object({ items: z.array(AffiliatePayoutSchema), nextAfter: IdSchema.nullable() })
  .strict();
export type AffiliatePayoutList = z.infer<typeof AffiliatePayoutListSchema>;

/** Per currency: what the next payout would carry, and what is still held. */
export const AffiliateBalanceSchema = z
  .object({
    currency: CurrencyCodeSchema,
    payableMinor: MinorUnitsSchema,
    holdingMinor: MinorUnitsSchema.nonnegative(),
    /** The currency's payout minimum, or `null` when none is set (nothing is paid in it). */
    minimumMinor: MinorUnitsSchema.positive().nullable(),
  })
  .strict();
export type AffiliateBalance = z.infer<typeof AffiliateBalanceSchema>;

/** `GET /businesses/:id/affiliate-payouts` — the balance and the payouts, newest first. */
export const BusinessAffiliatePayoutsSchema = z
  .object({
    /** `null` while `affiliates.payout_hold_days` is unset: nothing is paid out yet. */
    holdDays: z.int().min(0).nullable(),
    balances: z.array(AffiliateBalanceSchema),
    items: z.array(AffiliatePayoutSchema),
    nextAfter: IdSchema.nullable(),
  })
  .strict();
export type BusinessAffiliatePayouts = z.infer<typeof BusinessAffiliatePayoutsSchema>;
