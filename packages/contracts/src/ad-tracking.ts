/**
 * The tracking a sponsored card carries (`ADS-1`; P79).
 *
 * Its own file because three card shapes need it — the ad unit (`ads.ts`), the
 * search result card (`search.ts`) and the masonry card (`feed.ts`) — and
 * `ads.ts` itself imports from the other two. Keeping the leaf here is what
 * stops the three modules forming an import cycle.
 */

import { z } from 'zod';

/** A server-minted impression id: 128 random bits, base64url. The unit's only bearer token. */
export const AdImpressionIdSchema = z.string().regex(/^[A-Za-z0-9_-]{22}$/u);

/**
 * P101d · a call-tracking number (E.164) a unit shows in place of the
 * location's own, so a call to it is counted against the campaign that bought
 * it (ADR-144). Present only on an enterprise unit drawn as a location with one.
 */
export const AdTrackingPhoneSchema = z.string().regex(/^\+[1-9]\d{1,14}$/u);

/**
 * A closed list of buttons, so a creative cannot say anything in its call to
 * action. Here rather than in `ads.ts` since P101g: a card's creative needs it,
 * and this file is the leaf the three card shapes share.
 */
export const AD_CTA_KEYS = ['learn_more', 'view', 'book', 'message', 'shop'] as const;
export const AdCtaSchema = z.enum(AD_CTA_KEYS);
export type AdCta = z.infer<typeof AdCtaSchema>;

/**
 * TASK-101o · a co-brand partner's logo, as one small signed rendition (the
 * media pipeline's `thumb`, else `small`): a card draws it at icon size beside
 * the partner's name, so a ladder would be bytes nobody looks at.
 */
export const AdCoBrandLogoSchema = z
  .object({ url: z.url(), width: z.int().positive(), height: z.int().positive() })
  .strict();
export type AdCoBrandLogo = z.infer<typeof AdCoBrandLogoSchema>;

/**
 * P101g · what a co-branded unit says about its partner listing, beside the
 * brand (ADR-145). TASK-101o (q998) · `logo` is present only while the
 * partner's own plan carries `branding` — the rule its listing page follows —
 * and its logo is approved and not marked sensitive.
 */
export const AdCoBrandSchema = z
  .object({
    businessId: z.uuid(),
    name: z.string().min(1),
    logo: AdCoBrandLogoSchema.optional(),
  })
  .strict();
export type AdCoBrand = z.infer<typeof AdCoBrandSchema>;

/**
 * P101g · the creative an enterprise unit was served with, on a card whose
 * own shape (a search result, a masonry card) would otherwise draw only the
 * subject: the headline and body already filled for the location it was
 * drawn as, and a co-branded variant's partner. Present only on an
 * organization's unit; which surface draws it is the clients' (q996).
 */
export const AdCardCreativeSchema = z
  .object({
    headline: z.string(),
    body: z.string().nullable(),
    cta: AdCtaSchema,
    coBrand: AdCoBrandSchema.nullable(),
  })
  .strict();
export type AdCardCreative = z.infer<typeof AdCardCreativeSchema>;

/** What a sponsored card on a surface with its own card shape carries for its click. */
export const AdTrackingSchema = z
  .object({
    impressionId: AdImpressionIdSchema,
    trackingPhone: AdTrackingPhoneSchema.optional(),
    creative: AdCardCreativeSchema.optional(),
  })
  .strict();
export type AdTracking = z.infer<typeof AdTrackingSchema>;

/**
 * TASK-092g · `MON-2` (feature map §39 "Pay-to-remove-ads conversion"). The id
 * of one "remove ads" prompt a serve drew beside its units: 128 random bits,
 * base64url, like an impression id — and like one, it names a Redis record and
 * nothing else. Carried to a checkout, it is what attributes an ad-free upgrade
 * to the serve that prompted it.
 */
export const AdUpgradePromptIdSchema = z.string().regex(/^[A-Za-z0-9_-]{22}$/u);

/** What a serve answers beside its units when it may ask the viewer to go ad-free. */
export const AdUpgradePromptSchema = z
  .object({
    promptId: AdUpgradePromptIdSchema,
    /** After this instant a checkout carrying the id is no longer attributed to it. */
    expiresAt: z.iso.datetime({ offset: true }),
  })
  .strict();
export type AdUpgradePrompt = z.infer<typeof AdUpgradePromptSchema>;
