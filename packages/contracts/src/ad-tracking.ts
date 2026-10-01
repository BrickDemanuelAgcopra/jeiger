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

/** What a sponsored card on a surface with its own card shape carries for its click. */
export const AdTrackingSchema = z
  .object({ impressionId: AdImpressionIdSchema, trackingPhone: AdTrackingPhoneSchema.optional() })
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
