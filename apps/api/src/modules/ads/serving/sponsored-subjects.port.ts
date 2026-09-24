/**
 * `SPONSORED_SUBJECTS` — "is somebody paying for this thing to rank higher
 * right now?" (P87a · `EVT-10`; feature map §11 "featured override"; ADR-106).
 *
 * `SPONSORED_UNITS` answers *what to put in a slot*. This answers something
 * narrower and quieter: a boolean per subject, for the module that builds that
 * subject's **search document**. `SRCH-4`'s `sponsorship` weight has always
 * read one field — `featured` — and P79 fed it from `masonry.featured.buy`
 * alone. An Event Boost is the second thing that means it, and feature map
 * §11's Super Admin column has asked for exactly that since the beginning:
 * "Promotion product, limits, approval, **featured override**".
 *
 * Three properties, each of which is why this is a port and not a table read:
 *
 * - **the ads module decides, as always.** `modules/event` may not look at
 *   `ad_campaigns`, and nothing outside this module knows what "running" means
 *   for a campaign — approved, inside its window, not paused, not suspended.
 * - **it never throws.** An unreadable ads module means *not featured*, which
 *   is the ranking the platform had before `EVT-10`. The alternative — failing
 *   the document build — would take an event out of search entirely because an
 *   advertisement could not be checked, which is the wrong way round.
 * - **it is batched.** A document source loads ids in pages, and a per-row
 *   question would be a query per event on the indexer's hot path.
 *
 * It says nothing about *who* paid or *how much*: a ranking signal, not a
 * label. A sponsored **unit** is labelled `sponsored: true` by the surface that
 * drew it; a boosted event in organic results is not an advertisement and is
 * not marked as one.
 */

import type { AdSubjectType } from '@jeiger/contracts';

export const SPONSORED_SUBJECTS = Symbol.for('jeiger:ads:sponsored-subjects');

export interface SponsoredSubjectsPort {
  /**
   * Which of `subjectIds` a live, approved promotion is running on.
   *
   * Never throws: a failure answers the empty set, which reads as "none of
   * these is featured".
   */
  promotedIds(
    subjectType: AdSubjectType,
    subjectIds: readonly string[],
    now?: Date,
  ): Promise<ReadonlySet<string>>;
}
