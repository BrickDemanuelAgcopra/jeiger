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

/** What a sponsored card on a surface with its own card shape carries for its click. */
export const AdTrackingSchema = z.object({ impressionId: AdImpressionIdSchema }).strict();
export type AdTracking = z.infer<typeof AdTrackingSchema>;
