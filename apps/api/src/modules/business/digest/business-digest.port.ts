/**
 * `BUSINESS_DIGESTS` — "what generated text do these listings have?" (P84b ·
 * `BIZ-6`, `AI-1`; ADR-097).
 *
 * `modules/search` puts the AI snippet and the Popular Offerings on a result
 * card, and it may not read `business_ai_digests`. This is that question and
 * nothing else: no way to write, no provenance, no review text — a digest as a
 * page renders it, or nothing.
 *
 * **It is asked once per page, never once per card.** `toResultCard`'s whole
 * property is that a hit becomes a card with no second read of any store, so
 * the digests arrive in one batched call and are applied to the page after it
 * is built — the P55 rule, where the owner answers through a narrow port and
 * the caller decorates its own page from it, one batch each.
 *
 * **It applies the gates itself.** `ai.enabled` and `ai_business_digest` are
 * asked here, so a caller cannot render a summary the kill switch was supposed
 * to have taken down; an unavailable feature is an empty map, which is exactly
 * what a business with no digest looks like. That is why the answer is a map
 * of *present* entries rather than a map with nulls: one shape covers "AI is
 * off", "this listing has no digest" and "the store could not be read", and
 * none of the three is something a reader could act on.
 */

import type { BusinessDigest } from '@jeiger/contracts';

export const BUSINESS_DIGESTS = Symbol.for('jeiger:business:digests');

export interface BusinessDigestsPort {
  /** Digests for the listings that have one and may show it. Never throws. */
  digestsFor(businessIds: readonly string[]): Promise<ReadonlyMap<string, BusinessDigest>>;
}
