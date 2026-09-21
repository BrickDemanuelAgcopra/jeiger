/**
 * `BIZ-6`'s "AI snippet" and §9's "popular offerings", put on a page of result
 * cards (P84b · `AI-1`; ADR-097).
 *
 * **One batched read per page, after the cards are built.** `toResultCard`'s
 * whole property is that a hit becomes a card with no second read of any
 * store, so this is deliberately not inside it: the digests arrive in one call
 * for the whole page and are applied to the business cards among them — the
 * P55 rule, where the owner answers through a narrow port and the caller
 * decorates its own page, one batch each.
 *
 * **Not an indexed field, and that was the choice.** Putting the summary in
 * the search document would make a card free of even this one read, at the
 * price of a `dynamic: 'strict'` mapping change, a rebuild (P83b's), and a
 * summary that is stale from the moment the job rewrites it until the indexer
 * next touches the listing. A digest is rewritten on a schedule nothing else
 * knows about; a document is written when the *listing* changes. They are not
 * the same clock.
 *
 * **The snippet is replaced, not added to.** `SearchResultCardSchema` has said
 * since P21 that the generated summary would replace the highlighted fragments
 * rather than become a second field, and a card showing both would be two
 * summaries of one business. Where there is no digest the fragments stand —
 * which is every card until an operator turns the feature on.
 */

import type { BusinessDigest, SearchResultCard } from '@jeiger/contracts';

import type { BusinessDigestsPort } from '../../business/digest/business-digest.port.js';

/**
 * Apply whatever digests the business module will show for this page.
 *
 * Returns a new array; the input is not mutated, because a card may already be
 * in a sponsored list the caller built separately. An absent port (a process
 * with no `BusinessModule`, which `test/composition-roots.test.ts` allows for)
 * and an unreadable store both mean "no decoration" — a card without its
 * snippet is a card, while a search that fails because a decoration could not
 * be read is not.
 */
export async function decorateWithDigests(
  cards: readonly SearchResultCard[],
  digests: BusinessDigestsPort | null | undefined,
): Promise<SearchResultCard[]> {
  const businessIds = cards.flatMap((card) => (card.entityType === 'business' ? [card.id] : []));
  if (digests == null || businessIds.length === 0) return [...cards];

  const found = await digests.digestsFor(businessIds);
  if (found.size === 0) return [...cards];

  return cards.map((card) => {
    if (card.entityType !== 'business' || card.business === undefined) return card;
    const digest = found.get(card.id);
    if (digest === undefined) return card;
    return applyDigest(card, digest);
  });
}

function applyDigest(card: SearchResultCard, digest: BusinessDigest): SearchResultCard {
  const business = card.business;
  if (business === undefined) return card;

  return {
    ...card,
    // A digest with no summary keeps the matched fragments: the two other
    // parts can be present without it, and a card with an empty snippet where
    // it used to explain the match is a regression, not a feature.
    snippet: digest.summary === null ? card.snippet : [digest.summary],
    business: { ...business, popularOfferings: digest.offerings.map((offering) => offering.name) },
  };
}
