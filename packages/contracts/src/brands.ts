/**
 * White-label brands — the tenant manager's registry, domains and the rule that
 * decides which brand a request is for (TASK-107a · `MON-4`; feature map §39
 * "White-label / multi-brand deployments … Brand/tenant manager (domain, theme,
 * feature set, pricing, payment accounts)"; ADR-011).
 *
 * A brand is a **storefront over the shared JEIGER core** (ADR-011 §1): it has
 * its own name, theme, domains and feature set, and every product rule can be
 * overridden for it as a `brand:<slug>` config row (`config-scope.ts`) — but
 * the marketplace underneath (listings, events, profiles) is one. Its slug is
 * the scope value, so it never changes once a brand exists.
 *
 * Pure: the API's directory and middleware, the consoles and the tests all
 * read the same machine, hostname rule and resolution rule.
 */

import { z } from 'zod';

import { RevenueBucketSchema } from './commerce.js';
import { BrandIdSchema } from './config-scope.js';
import { FlagKeySchema } from './flag-keys.js';
import { CountryCodeSchema, IdSchema, IsoDateTimeSchema } from './primitives.js';

/*
 * ---------------------------------------------------------------------------
 * The brand and its life
 * ---------------------------------------------------------------------------
 */

/**
 * `draft` → `active` ⇄ `suspended`, and `retired` from any of them. Only an
 * `active` brand is ever resolved for a request; a draft is being set up, a
 * suspended one answers as the core until reinstated, and a retired one is
 * gone for good (its slug stays taken, so its config rows can never be
 * inherited by somebody else).
 */
export const BRAND_STATES = ['draft', 'active', 'suspended', 'retired'] as const;
export const BrandStateSchema = z.enum(BRAND_STATES);
export type BrandState = z.infer<typeof BrandStateSchema>;

export const BRAND_ACTIONS = ['activate', 'suspend', 'reinstate', 'retire'] as const;
export const BrandActionSchema = z.enum(BRAND_ACTIONS);
export type BrandAction = z.infer<typeof BrandActionSchema>;

const BRAND_TRANSITIONS: Readonly<Record<BrandState, Partial<Record<BrandAction, BrandState>>>> = {
  draft: { activate: 'active', retire: 'retired' },
  active: { suspend: 'suspended', retire: 'retired' },
  suspended: { reinstate: 'active', retire: 'retired' },
  retired: {},
};

/** The state an action moves a brand to, or `null` when it is not allowed from there. */
export function brandTransition(from: BrandState, action: BrandAction): BrandState | null {
  return BRAND_TRANSITIONS[from][action] ?? null;
}

/** Suspending or retiring takes a storefront down at once, so it says why. */
export const BRAND_ACTIONS_NEEDING_REASON: readonly BrandAction[] = ['suspend', 'retire'];

export function brandActionNeedsReason(action: BrandAction): boolean {
  return BRAND_ACTIONS_NEEDING_REASON.includes(action);
}

/*
 * ---------------------------------------------------------------------------
 * Hostnames and their verification
 * ---------------------------------------------------------------------------
 */

const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
const ALL_DIGITS_AND_DOTS = /^[0-9.]+$/u;

/**
 * A hostname a brand may claim, in its one stored form: lower case, ASCII
 * (an internationalised name is claimed in its `xn--` form), no port, no
 * trailing dot, at least two labels, every label 1–63 letters, digits and
 * inner hyphens, 253 characters at most, and never an IPv4 address. `null`
 * when the input is none of that.
 */
export function normalizeBrandHostname(input: string): string | null {
  const host = input.trim().toLowerCase();
  if (host.length === 0 || host.length > 253) return null;
  if (ALL_DIGITS_AND_DOTS.test(host)) return null;
  const labels = host.split('.');
  if (labels.length < 2) return null;
  return labels.every((label) => LABEL.test(label)) ? host : null;
}

export const BrandHostnameSchema = z
  .string()
  .max(253)
  .refine((value) => normalizeBrandHostname(value) === value, {
    message: 'Expected a lower-case hostname such as shop.example.com',
  });

/**
 * `pending` until the TXT challenge has been seen, then `verified` for good
 * (ADR-011 §3; re-checking a verified name is PRD §12 q1173). Only a verified
 * domain of an active brand resolves a request.
 */
export const BRAND_DOMAIN_STATES = ['pending', 'verified'] as const;
export const BrandDomainStateSchema = z.enum(BRAND_DOMAIN_STATES);
export type BrandDomainState = z.infer<typeof BrandDomainStateSchema>;

/** The DNS name the challenge is published at. */
export function brandDomainChallengeName(hostname: string): string {
  return `_jeiger-verify.${hostname}`;
}

/** The TXT value that proves control: `jeiger-verify=<token>`. */
export function brandDomainChallengeValue(token: string): string {
  return `jeiger-verify=${token}`;
}

/**
 * Whether a TXT lookup's answer carries the challenge. A record split into
 * several strings is one value (RFC 7208 §3.3 joins them), so each record's
 * chunks are joined before comparing, and surrounding whitespace is ignored.
 */
export function brandDomainChallengeMet(
  records: readonly (readonly string[])[],
  token: string,
): boolean {
  const expected = brandDomainChallengeValue(token);
  return records.some((chunks) => chunks.join('').trim() === expected);
}

/*
 * ---------------------------------------------------------------------------
 * Which brand a request is for
 * ---------------------------------------------------------------------------
 */

/** The request header a brand's own app or server-side renderer names its brand in. */
export const BRAND_HEADER = 'x-jeiger-brand';

export type RequestBrandVerdict =
  | { readonly kind: 'core' }
  | { readonly kind: 'brand'; readonly slug: string }
  | { readonly kind: 'refused'; readonly reason: 'unknown_brand' | 'brand_mismatch' };

/**
 * The rule (ADR-011 §2), given what the directory knows:
 *
 * - `hostBrand` — the active brand whose **verified** domain the request was
 *   addressed to, or `null`;
 * - `header` — the raw `x-jeiger-brand` value, or `null` when absent;
 * - `headerBrand` — whether that value names an active brand.
 *
 * A verified host decides, and a header that names a **different** brand is
 * refused rather than ignored (a client confused about where it is should hear
 * so). Without a brand host, the header decides; one that names no active
 * brand is refused — answering as the core instead would quietly show a
 * brand's customers somebody else's prices. Neither present is the core.
 */
export function resolveRequestBrand(input: {
  readonly hostBrand: string | null;
  readonly header: string | null;
  readonly headerBrand: boolean;
}): RequestBrandVerdict {
  const header = input.header?.trim() ?? '';
  if (input.hostBrand !== null) {
    if (header.length > 0 && header !== input.hostBrand) {
      return { kind: 'refused', reason: 'brand_mismatch' };
    }
    return { kind: 'brand', slug: input.hostBrand };
  }
  if (header.length === 0) return { kind: 'core' };
  if (!input.headerBrand) return { kind: 'refused', reason: 'unknown_brand' };
  return { kind: 'brand', slug: header };
}

/*
 * ---------------------------------------------------------------------------
 * Accounts and money per brand (TASK-107b · ADR-170)
 * ---------------------------------------------------------------------------
 */

/**
 * Whether a session of an account whose home brand is `homeBrand` may be used
 * by a request for `requestBrand` (ADR-170 §2).
 *
 * `requestBrand` is the brand id the request resolved to, `null` for the core,
 * and `undefined` when nothing was resolved because `white_label` is off — the
 * kill switch binds nothing, so every account keeps working on the core.
 * Otherwise the two must be equal: a brand's account is refused on the core and
 * on every other brand, and a core account on every brand. That is what stops
 * the `x-jeiger-brand` header (a storefront, not a credential, q1171) changing
 * which prices a signed-in person is shown.
 */
export function sessionBrandAllowed(
  requestBrand: string | null | undefined,
  homeBrand: string | null,
): boolean {
  return requestBrand === undefined || requestBrand === homeBrand;
}

/**
 * The brand a money movement went through (ADR-170 §4), in order:
 *
 * 1. the caller's own answer, when it gave one (`null` included: "the core");
 * 2. the **paying account's** home brand — a person pays their own storefront's
 *    prices and their money is their storefront's, even when somebody else's
 *    request set the charge off (the loser of a game a brand's member started);
 * 3. the request's brand, for a movement no account pays (a guest's ticket);
 * 4. otherwise the core.
 *
 * `payerHomeBrand` is `undefined` when no account pays, and `null` when a core
 * account does — which is why a core payer on a brand's request is still the
 * core.
 */
export function movementBrandOf(input: {
  readonly explicit?: string | null | undefined;
  readonly payerHomeBrand?: string | null | undefined;
  readonly requestBrand?: string | null | undefined;
}): string | null {
  if (input.explicit !== undefined) return input.explicit;
  if (input.payerHomeBrand !== undefined) return input.payerHomeBrand;
  return input.requestBrand ?? null;
}

/** Why a sign-in on the wrong storefront is refused — after the credentials were proved. */
export const BRAND_SIGN_IN_REJECTION = 'other_brand';

/** The longest window one operator's revenue read covers. */
export const BRAND_REVENUE_MAX_DAYS = 366;

/** `GET /businesses/:id/brands/:brandId/revenue` — the operator's own brand, by stream. */
export const BrandRevenueQuerySchema = z
  .object({ from: IsoDateTimeSchema, to: IsoDateTimeSchema })
  .strict()
  .refine((query) => Date.parse(query.from) < Date.parse(query.to), {
    message: '`from` must be before `to`.',
    path: ['to'],
  })
  .refine(
    (query) => Date.parse(query.to) - Date.parse(query.from) <= BRAND_REVENUE_MAX_DAYS * 86_400_000,
    { message: `A window is at most ${BRAND_REVENUE_MAX_DAYS} days.`, path: ['to'] },
  );
export type BrandRevenueQuery = z.infer<typeof BrandRevenueQuerySchema>;

export const BrandRevenueSchema = z
  .object({
    brandId: IdSchema,
    from: IsoDateTimeSchema,
    to: IsoDateTimeSchema,
    /** One bucket per stream (`key`; `unattributed` for a movement no stream earns from) and currency. */
    items: z.array(RevenueBucketSchema),
  })
  .strict();
export type BrandRevenue = z.infer<typeof BrandRevenueSchema>;

/*
 * ---------------------------------------------------------------------------
 * What an operator may set
 * ---------------------------------------------------------------------------
 */

/**
 * The settings a brand's operator writes for its own brand from the dashboard
 * (feature map §39 "theme"): its name, logo, favicon and colours — the four
 * `site.*` keys the catalogue already scopes to a brand. Every other product
 * rule overridden for a brand is a JEIGER decision written at `/admin/config`
 * with a `brand:<slug>` scope (PRD §12 q1172).
 */
export const BRAND_OPERATOR_SETTINGS = [
  'site.name',
  'site.logo_url',
  'site.favicon_url',
  'site.brand_colors',
] as const;
export type BrandOperatorSetting = (typeof BRAND_OPERATOR_SETTINGS)[number];
export const BrandOperatorSettingSchema = z.enum(BRAND_OPERATOR_SETTINGS);

export function isBrandOperatorSetting(key: string): key is BrandOperatorSetting {
  return (BRAND_OPERATOR_SETTINGS as readonly string[]).includes(key);
}

/** The config key a brand's feature set is kept in (`brand:<slug>` scope). */
export const BRAND_FEATURE_SET_KEY = 'brand.disabled_features';

/*
 * ---------------------------------------------------------------------------
 * Writes
 * ---------------------------------------------------------------------------
 */

/** What an administrator registers: a `draft` brand an operator partner runs. */
export const BrandInputSchema = z
  .object({
    slug: BrandIdSchema,
    name: z.string().trim().min(1).max(120),
    /** A `brand`-kind partner (ADR-164); its business is the operator's dashboard. */
    operatorPartnerId: IdSchema,
    /** The country the brand is sold in first; a reporting default, never a gate. */
    defaultCountry: CountryCodeSchema,
  })
  .strict();
export type BrandInput = z.infer<typeof BrandInputSchema>;

/** The slug is the config scope, so it is not here: it never changes. */
export const BrandUpdateSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    defaultCountry: CountryCodeSchema,
  })
  .strict();
export type BrandUpdate = z.infer<typeof BrandUpdateSchema>;

export const BrandTransitionSchema = z
  .object({ action: BrandActionSchema, reason: z.string().trim().min(1).max(1000).nullable() })
  .strict();
export type BrandTransition = z.infer<typeof BrandTransitionSchema>;

export const BrandDomainInputSchema = z
  .object({
    hostname: z
      .string()
      .max(253)
      .transform((value, context) => {
        const host = normalizeBrandHostname(value);
        if (host === null) {
          context.addIssue({
            code: 'custom',
            message: 'Expected a hostname such as shop.example.com',
          });
          return z.NEVER;
        }
        return host;
      }),
  })
  .strict();
export type BrandDomainInput = z.infer<typeof BrandDomainInputSchema>;

/** One theme setting's new value; the key's own catalogue schema judges it. */
export const BrandSettingWriteSchema = z.object({ value: z.unknown() }).strict();
export type BrandSettingWrite = z.infer<typeof BrandSettingWriteSchema>;

export const BrandFeatureSetWriteSchema = z
  .object({
    disabled: z
      .array(FlagKeySchema)
      .max(500)
      .refine((keys) => new Set(keys).size === keys.length, { message: 'A flag is listed twice' }),
  })
  .strict();
export type BrandFeatureSetWrite = z.infer<typeof BrandFeatureSetWriteSchema>;

/*
 * ---------------------------------------------------------------------------
 * Reads
 * ---------------------------------------------------------------------------
 */

export const BrandDomainSchema = z
  .object({
    id: IdSchema,
    brandId: IdSchema,
    hostname: BrandHostnameSchema,
    state: BrandDomainStateSchema,
    /** Where to publish the challenge, and what to publish. */
    challengeName: z.string(),
    challengeValue: z.string(),
    verifiedAt: IsoDateTimeSchema.nullable(),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type BrandDomain = z.infer<typeof BrandDomainSchema>;

export const BrandDomainListSchema = z.object({ items: z.array(BrandDomainSchema) }).strict();
export type BrandDomainList = z.infer<typeof BrandDomainListSchema>;

export const BrandSchema = z
  .object({
    id: IdSchema,
    slug: BrandIdSchema,
    name: z.string(),
    state: BrandStateSchema,
    stateReason: z.string().nullable(),
    operatorPartnerId: IdSchema,
    defaultCountry: CountryCodeSchema,
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type Brand = z.infer<typeof BrandSchema>;

export const BrandListSchema = z
  .object({ items: z.array(BrandSchema), nextAfter: IdSchema.nullable() })
  .strict();
export type BrandList = z.infer<typeof BrandListSchema>;

/** One theme setting as the operator sees it: its own value, and what is shown. */
export const BrandSettingSchema = z
  .object({
    key: BrandOperatorSettingSchema,
    /** `true` when the brand has its own row; otherwise the core's value shows. */
    overridden: z.boolean(),
    value: z.unknown(),
  })
  .strict();
export type BrandSetting = z.infer<typeof BrandSettingSchema>;

export const BrandSettingsSchema = z
  .object({ brandId: IdSchema, items: z.array(BrandSettingSchema) })
  .strict();
export type BrandSettings = z.infer<typeof BrandSettingsSchema>;

export const BrandFeatureSetSchema = z
  .object({ brandId: IdSchema, disabled: z.array(FlagKeySchema) })
  .strict();
export type BrandFeatureSet = z.infer<typeof BrandFeatureSetSchema>;

/**
 * `GET /brand` — what a client needs to draw the storefront it is on: the
 * brand (or `null` for the core) and the four theme settings resolved for it.
 */
export const BrandPresentationSchema = z
  .object({
    brand: z.object({ slug: BrandIdSchema, name: z.string() }).strict().nullable(),
    siteName: z.string(),
    logoUrl: z.string().nullable(),
    faviconUrl: z.string().nullable(),
    colors: z.record(z.string(), z.string()),
  })
  .strict();
export type BrandPresentation = z.infer<typeof BrandPresentationSchema>;

/*
 * ---------------------------------------------------------------------------
 * Refusals
 * ---------------------------------------------------------------------------
 */

/**
 * `not_found` reaches the wire as 404, `invalid` as 400, `switched_off` as
 * `can()`'s `flag` (403); every other reason is a 409 carrying it.
 */
export const BRAND_REJECTIONS = [
  'not_found',
  'invalid',
  'switched_off',
  'slug_taken',
  'invalid_transition',
  'reason_required',
  'not_brand_partner',
  'partner_not_active',
  'hostname_taken',
  'not_verified',
  'not_operator_setting',
  // TASK-107i · only a failed operator payout is tried again by hand.
  'not_retryable',
] as const;
export type BrandRejection = (typeof BRAND_REJECTIONS)[number];
