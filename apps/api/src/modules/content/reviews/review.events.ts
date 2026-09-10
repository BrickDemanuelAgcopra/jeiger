/**
 * `review.created` — the one event reviews publish (`REV-1`).
 *
 * **Only on the first review a person writes about an entity**, not on every
 * edit. Its two consumers are the owner's notification and the search
 * document's rating: an edit that changes a four to a five is carried into the
 * index by the aggregate the indexer re-reads, and a second "somebody reviewed
 * you" for a review the owner has already seen would be noise. A moderator's
 * removal is likewise not a creation.
 *
 * The payload names the **reviewed entity** rather than only the review,
 * because a consumer keying on `subject` alone would know a review id and
 * nothing it could act on: `SearchCdcConsumer` has to reindex a business, and a
 * review id does not tell it which one.
 *
 * **A failed publish is logged and never thrown**, the trade every publisher in
 * this repository makes: the review is already committed, so the API's answer
 * is correct, and a lost event costs a stale rating in the index until the next
 * write or reindex rather than a wrong row.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { ReviewEntityType } from '@jeiger/contracts';

import { EventBusPublisher } from '../../../infra/event-bus/event-bus.publisher.js';
import type { ReviewRow } from './entities/review.entity.js';

@Injectable()
export class ReviewEvents {
  private readonly logger = new Logger(ReviewEvents.name);

  constructor(private readonly events: EventBusPublisher) {}

  async created(review: ReviewRow): Promise<void> {
    try {
      await this.events.publish({
        name: 'review.created',
        actor: { type: 'user', id: review.userId },
        subject: { type: 'review', id: review.id },
        payload: {
          reviewId: review.id,
          entityType: review.entityType satisfies ReviewEntityType,
          entityId: review.entityId,
          rating: review.rating,
          // Whether it says anything, so a notification can lead with the words
          // when there are some — without carrying the words themselves onto a
          // stream that is not the place for user text.
          hasText: review.text !== null,
        },
      });
    } catch (error) {
      this.logger.error(
        `Could not publish review.created for ${review.id}: ` +
          (error instanceof Error ? error.message : String(error)),
      );
    }
  }
}
