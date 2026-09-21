/**
 * `REVIEW_EXCERPTS`, over `ReviewStore` (P84b · ADR-097).
 *
 * Two lines of query and a projection that **removes** four columns. That is
 * the whole class, and it is a class rather than a `useExisting` on
 * `ReviewStore` precisely because of the removal: binding the store would give
 * the caller `update`, `listByAuthor` and every row's `userId`.
 *
 * `sort: 'default'` is the page's own order, so a model reads what a visitor
 * would read first, and `hasText` leaves out the ratings with no words —
 * there is nothing in a bare five stars to quote.
 */

import { Injectable } from '@nestjs/common';

import { ReviewStore } from './review.store.js';
import type { ReviewExcerpt, ReviewExcerptsPort } from './review-excerpts.port.js';

@Injectable()
export class ReviewExcerptsSource implements ReviewExcerptsPort {
  constructor(private readonly reviews: ReviewStore) {}

  async excerptsFor(
    entityType: 'business',
    entityId: string,
    limit: number,
  ): Promise<readonly ReviewExcerpt[]> {
    if (limit <= 0) return [];

    // Deliberately not caught: the port's contract is that an unreadable store
    // throws, so a caller cannot mistake "could not read the reviews" for "this
    // business has none".
    const rows = await this.reviews.list({
      entityType,
      entityId,
      sort: 'default',
      hasText: true,
      limit,
      offset: 0,
    });

    return rows.flatMap((row) =>
      row.text === null || row.text.trim().length === 0
        ? []
        : [{ reviewId: row.id, text: row.text }],
    );
  }
}
