/**
 * The creative engine — co-branded and dynamic-content creatives on an
 * organization's `enterprise` campaigns (P101g · `ADS-3`; feature map §26
 * row 4 "co-branded, dynamic content ads", Super Admin "creative engine";
 * PRD §12 q994–q998; ADR-145).
 *
 * A campaign keeps the creative it was reviewed with. A **variant** is a
 * further creative on it, served in rotation with the campaign's own once it
 * is approved. Each variant is reviewed by itself — creative review gates
 * every one, whatever the campaign's own status:
 *
 * - `standard` — another headline, body, image and button;
 * - `co_branded` — a creative that names a **partner** listing beside the
 *   brand. Two parties approve it: a marketing member of the partner first
 *   (so nobody's name is put on an advertisement without them), then review.
 *   The partner can withdraw that consent at any time, which retires it;
 * - `dynamic` — a template whose fields are **filled per served location**
 *   from that location's listing (`{{location.name}}`, `{{location.city}}`).
 *   The template is what is reviewed, and the console reads it filled for
 *   every covered location. A location that cannot fill a field is not
 *   served this variant.
 */

import { z } from 'zod';

import { AdCtaSchema } from './ad-tracking.js';
import { IdSchema, IsoDateTimeSchema } from './primitives.js';

/* ------------------------------------------------------------ vocabulary */

export const AD_CREATIVE_VARIANT_KINDS = ['standard', 'co_branded', 'dynamic'] as const;
export const AdCreativeVariantKindSchema = z.enum(AD_CREATIVE_VARIANT_KINDS);
export type AdCreativeVariantKind = z.infer<typeof AdCreativeVariantKindSchema>;

export const AD_CREATIVE_VARIANT_STATUSES = [
  'draft',
  'awaiting_partner',
  'in_review',
  'approved',
  'rejected',
  'declined',
  'retired',
] as const;
export const AdCreativeVariantStatusSchema = z.enum(AD_CREATIVE_VARIANT_STATUSES);
export type AdCreativeVariantStatus = z.infer<typeof AdCreativeVariantStatusSchema>;

/** Who moves a variant: the organization, the co-brand partner, an administrator, or the review mode. */
export const AD_CREATIVE_VARIANT_ACTORS = ['advertiser', 'partner', 'admin', 'system'] as const;
export type AdCreativeVariantActor = (typeof AD_CREATIVE_VARIANT_ACTORS)[number];

/**
 * Every move a variant can make, and who may make it. A co-branded variant
 * reaches review only through its partner; any other goes there directly
 * (`variantSubmitTarget`). Editing is a draft's, a rejected or a declined
 * variant's — which sends it back to draft.
 */
export const AD_CREATIVE_VARIANT_TRANSITIONS: Readonly<
  Record<
    AdCreativeVariantStatus,
    Partial<Record<AdCreativeVariantStatus, readonly AdCreativeVariantActor[]>>
  >
> = {
  draft: {
    awaiting_partner: ['advertiser'],
    in_review: ['advertiser'],
    retired: ['advertiser'],
  },
  awaiting_partner: {
    in_review: ['partner'],
    declined: ['partner'],
    draft: ['advertiser'],
    retired: ['advertiser'],
  },
  in_review: {
    approved: ['admin', 'system'],
    rejected: ['admin'],
    // The partner's consent can be withdrawn before review as well as after it.
    retired: ['advertiser', 'partner'],
  },
  approved: { retired: ['advertiser', 'partner', 'admin'] },
  rejected: { draft: ['advertiser'], retired: ['advertiser'] },
  declined: { draft: ['advertiser'], retired: ['advertiser'] },
  retired: {},
};

export function canTransitionVariant(
  from: AdCreativeVariantStatus,
  to: AdCreativeVariantStatus,
  actor: AdCreativeVariantActor,
): boolean {
  return AD_CREATIVE_VARIANT_TRANSITIONS[from][to]?.includes(actor) ?? false;
}

/** Where submitting a draft takes it: a co-branded one to its partner, any other to review. */
export function variantSubmitTarget(kind: AdCreativeVariantKind): AdCreativeVariantStatus {
  return kind === 'co_branded' ? 'awaiting_partner' : 'in_review';
}

/** The statuses whose text may still change — editing one sends it back to draft. */
export const AD_CREATIVE_VARIANT_EDITABLE: readonly AdCreativeVariantStatus[] = [
  'draft',
  'rejected',
  'declined',
];

/* ------------------------------------------------- dynamic content */

/** The fields a dynamic template may name, each filled from the served location's listing. */
export const AD_DYNAMIC_CREATIVE_TOKENS = ['location.name', 'location.city'] as const;
export type AdDynamicCreativeToken = (typeof AD_DYNAMIC_CREATIVE_TOKENS)[number];

/** What a served location offers a template. `null` is "this listing cannot fill it". */
export interface AdDynamicCreativeFacts {
  readonly name: string;
  readonly city: string | null;
}

const TOKEN = /\{\{\s*([a-z.]+)\s*\}\}/gu;

/** The tokens a text names, in order, repeats included. */
export function dynamicTokensOf(text: string): string[] {
  return [...text.matchAll(TOKEN)].map((match) => match[1] ?? '');
}

export type AdCreativeTextProblem =
  'unknown_token' | 'unbalanced' | 'no_tokens' | 'tokens_not_allowed';

/**
 * Why a variant's text cannot be stored. A dynamic variant names at least one
 * known token across its headline and body and nothing else in braces; any
 * other kind names none.
 */
export function creativeTextProblems(
  kind: AdCreativeVariantKind,
  texts: readonly string[],
): { readonly index: number; readonly problem: AdCreativeTextProblem }[] {
  const problems: { index: number; problem: AdCreativeTextProblem }[] = [];
  let tokens = 0;
  texts.forEach((text, index) => {
    const named = dynamicTokensOf(text);
    tokens += named.length;
    const rest = text.replace(TOKEN, '');
    if (rest.includes('{{') || rest.includes('}}')) problems.push({ index, problem: 'unbalanced' });
    if (kind !== 'dynamic') {
      if (named.length > 0) problems.push({ index, problem: 'tokens_not_allowed' });
      return;
    }
    if (named.some((token) => !(AD_DYNAMIC_CREATIVE_TOKENS as readonly string[]).includes(token)))
      problems.push({ index, problem: 'unknown_token' });
  });
  if (kind === 'dynamic' && tokens === 0) problems.push({ index: 0, problem: 'no_tokens' });
  return problems;
}

/**
 * A template filled for one location, cut to `max` characters with an
 * ellipsis — or `null` when the location cannot fill a field it names, so the
 * unit falls back to another creative rather than printing a hole.
 */
export function fillDynamicCreative(
  template: string,
  facts: AdDynamicCreativeFacts,
  max: number,
): string | null {
  let missing = false;
  const filled = template.replace(TOKEN, (_whole, token: string) => {
    const value =
      token === 'location.name' ? facts.name : token === 'location.city' ? facts.city : null;
    if (value === null || value.trim() === '') {
      missing = true;
      return '';
    }
    return value.trim();
  });
  if (missing) return null;
  const text = filled.replace(/\s+/gu, ' ').trim();
  if (text.length <= max) return text;
  return `${text.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

/* ------------------------------------------------------------- the wire */

/** The same bounds as a campaign's own creative (`AdCreativeInputSchema`). */
export const AD_CREATIVE_HEADLINE_MAX = 60;
export const AD_CREATIVE_BODY_MAX = 140;

/** `POST /organizations/:id/ads/campaigns/:campaignId/creatives` and `PUT …/:variantId`. */
export const AdCreativeVariantWriteSchema = z
  .strictObject({
    kind: AdCreativeVariantKindSchema,
    headline: z.string().trim().min(1).max(AD_CREATIVE_HEADLINE_MAX),
    body: z.string().trim().max(AD_CREATIVE_BODY_MAX).nullish(),
    imageMediaId: IdSchema.nullish(),
    cta: AdCtaSchema,
    /** A co-branded variant's partner listing; nothing else names one. */
    partnerBusinessId: IdSchema.nullish(),
  })
  .refine((body) => (body.kind === 'co_branded') === (body.partnerBusinessId != null), {
    message: 'A co-branded creative names its partner, and no other kind does.',
    path: ['partnerBusinessId'],
  })
  .superRefine((body, context) => {
    for (const { index, problem } of creativeTextProblems(body.kind, [
      body.headline,
      body.body ?? '',
    ])) {
      context.addIssue({
        code: 'custom',
        message: problem,
        path: [index === 0 ? 'headline' : 'body'],
      });
    }
  });
export type AdCreativeVariantWrite = z.infer<typeof AdCreativeVariantWriteSchema>;

/** `POST /admin/ads/creatives/:variantId/decision`. */
export const AdCreativeDecisionSchema = z
  .strictObject({
    decision: z.enum(['approve', 'reject', 'retire']),
    note: z.string().trim().min(1).max(500).nullish(),
  })
  .refine((body) => body.decision === 'approve' || body.note != null, {
    message: 'Say why, so the organization can fix it.',
    path: ['note'],
  });
export type AdCreativeDecision = z.infer<typeof AdCreativeDecisionSchema>;

/** One covered location's filling of a dynamic template, for the reviewer (and the organization). */
export const AdCreativePreviewSchema = z.strictObject({
  businessId: IdSchema,
  headline: z.string().nullable(),
  body: z.string().nullable(),
  /** Whether this location is served the variant — `false` when it cannot fill a field. */
  served: z.boolean(),
});
export type AdCreativePreview = z.infer<typeof AdCreativePreviewSchema>;

export const AdCreativeVariantSchema = z.strictObject({
  id: IdSchema,
  campaignId: IdSchema,
  organizationId: IdSchema,
  /** The asking brand, so a co-brand partner knows who asks (q1012); `null` once it is gone. */
  organizationName: z.string().nullable(),
  kind: AdCreativeVariantKindSchema,
  status: AdCreativeVariantStatusSchema,
  headline: z.string(),
  body: z.string().nullable(),
  imageMediaId: IdSchema.nullable(),
  cta: AdCtaSchema,
  /** The co-brand partner; `name` is `null` when the listing is gone. */
  partner: z.strictObject({ businessId: IdSchema, name: z.string().nullable() }).nullable(),
  partnerDecidedAt: IsoDateTimeSchema.nullable(),
  reviewNote: z.string().nullable(),
  /** A dynamic variant filled for each covered location; `[]` for any other kind. */
  previews: z.array(AdCreativePreviewSchema),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
});
export type AdCreativeVariant = z.infer<typeof AdCreativeVariantSchema>;

export const AdCreativeVariantListSchema = z.strictObject({
  items: z.array(AdCreativeVariantSchema),
});
export type AdCreativeVariantList = z.infer<typeof AdCreativeVariantListSchema>;

/** `GET /admin/ads/creatives` — the review queue and the rest, a page at a time. */
export const AdCreativeVariantPageSchema = z.strictObject({
  items: z.array(AdCreativeVariantSchema),
  total: z.int().nonnegative(),
});
export type AdCreativeVariantPage = z.infer<typeof AdCreativeVariantPageSchema>;
