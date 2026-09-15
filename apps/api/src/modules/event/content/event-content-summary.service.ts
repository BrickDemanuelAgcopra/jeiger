/**
 * What a single-event read adds for the viewer's side of the page's content
 * (`EVT-9`; P50 · TASK-050): the album's size and whether they may add to it,
 * and whether the review composer is shown.
 *
 * Both answers come from the decision that enforces them — the album from
 * `MediaOwnerRegistry.canContribute`, the composer from
 * `EventReviewEligibility` — so a button on the page is a button the write
 * accepts. Lists carry neither.
 */

import { Inject, Injectable } from '@nestjs/common';
import type { EventAlbumSummary, ReviewComposer } from '@jeiger/contracts';

import { MEDIA_LOOKUP, type MediaLookupPort } from '../../content/media/media-lookup.port.js';
import { MediaOwnerRegistry } from '../../content/media/owners/media-owner.registry.js';
import type { Principal } from '../../identity/identity.types.js';
import type { EventRow } from '../entities/event.entity.js';
import { EventReviewEligibility } from './event-review-eligibility.service.js';

export interface EventContentSummary {
  readonly album: EventAlbumSummary;
  readonly reviewComposer: ReviewComposer;
}

@Injectable()
export class EventContentSummaries {
  constructor(
    @Inject(MEDIA_LOOKUP) private readonly media: MediaLookupPort,
    private readonly owners: MediaOwnerRegistry,
    private readonly reviews: EventReviewEligibility,
  ) {}

  async summaryFor(principal: Principal | null, event: EventRow): Promise<EventContentSummary> {
    const [images, videos, canContribute, reviewComposer] = await Promise.all([
      this.media.countFor('event', event.id, 'image'),
      this.media.countFor('event', event.id, 'video'),
      principal === null
        ? Promise.resolve(false)
        : this.owners.canContribute('event', event.id, principal),
      this.reviews.composerFor(principal, event),
    ]);
    return { album: { photoCount: images + videos, canContribute }, reviewComposer };
  }
}
