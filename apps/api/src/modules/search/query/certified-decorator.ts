/**
 * The Certified Partner badge, put on a page of result cards (TASK-106o ·
 * `MON-3`; PRD §12 q1101; ADR-162 §1).
 *
 * **A decoration, never an indexed field — the digest rule.** The badge is
 * answered per request so that a suspension, a revocation or a failed partner
 * statement takes it off the next read (q1101); a search document is written
 * when the *listing* changes, which none of those is. So the indexer never
 * writes `certified` (its root has no `PartnersModule`), and this applies it
 * after the page is built, one batched read through `CERTIFIED_BUSINESSES`.
 *
 * `badges` gains `certified` exactly when `business.certifiedPrograms` is
 * non-empty, and loses one that an older document might carry — the card
 * cannot disagree with itself.
 *
 * The `badges` *filter* still reads the index, where `certified` never is, so
 * filtering on it finds nothing (PRD §12 q1138).
 */

import type { CertifiedProgramBadge, SearchResultCard } from '@jeiger/contracts';

import type { CertifiedBusinessesPort } from '../../monetization/partners/partners.types.js';

const CERTIFIED = 'certified';

/**
 * Apply the badge to the business cards on this page.
 *
 * Returns a new array, as `decorateWithDigests` does. An absent port (a root
 * without the program) and an unreadable store — the port never throws — both
 * mean no card is certified.
 */
export async function decorateWithCertifications(
  cards: readonly SearchResultCard[],
  certified: CertifiedBusinessesPort | null | undefined,
): Promise<SearchResultCard[]> {
  const businessIds = cards.flatMap((card) => (card.entityType === 'business' ? [card.id] : []));
  const found =
    certified == null || businessIds.length === 0
      ? new Map<string, readonly CertifiedProgramBadge[]>()
      : await certified.certifiedProgramsAmong(businessIds);

  return cards.map((card) => {
    if (card.entityType !== 'business' || card.business === undefined) return card;
    const programs = found.get(card.id) ?? [];
    const others = card.badges.filter((badge) => badge !== CERTIFIED);
    return {
      ...card,
      badges: programs.length === 0 ? others : [...others, CERTIFIED],
      business: { ...card.business, certifiedPrograms: [...programs] },
    };
  });
}
