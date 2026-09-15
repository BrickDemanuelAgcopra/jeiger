/**
 * The group module's own answers to `GroupSignalRegistry` (`GRP-4`; P50 ·
 * TASK-050): for an organizer, the approved groups they are Primary Organizer
 * of, the active members across them, and those groups' ratings.
 *
 * "Runs a group" is the Primary Organizer (`groups.primary_organizer_id`), not
 * every Co-Organizer: a reputation for a group's quality belongs to the person
 * answerable for it, and a Co-Organizer's own events count through the event
 * contributor already (q294).
 *
 * Ratings go in as the event contributor's do: the displayed aggregate only, as
 * a fraction of `review.rating_scale_max`, weighted by its review count.
 */

import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import type { OrganizerSignals } from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import {
  REVIEW_AGGREGATE_LOOKUP,
  type ReviewAggregateLookup,
} from '../../content/reviews/review-aggregate.port.js';
import {
  GroupSignalRegistry,
  type GroupSignalContributor,
} from '../signals/group-signal.registry.js';
import { GroupInsightsStore } from './group-insights.store.js';

@Injectable()
export class GroupOrganizerSignalContributor implements GroupSignalContributor, OnModuleInit {
  readonly name = 'group';

  constructor(
    private readonly registry: GroupSignalRegistry,
    private readonly insights: GroupInsightsStore,
    private readonly config: ConfigStore,
    @Inject(REVIEW_AGGREGATE_LOOKUP) private readonly reviews: ReviewAggregateLookup,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async organizerSignals(userId: string): Promise<Partial<OrganizerSignals>> {
    const groups = await this.insights.groupsRunBy(userId);
    if (groups.length === 0) return {};

    const scaleMax = await this.config.get('review.rating_scale_max');
    const aggregates = await this.reviews.aggregatesFor(
      'group',
      groups.map((group) => group.id),
    );
    let ratingFractionSum = 0;
    let ratingCount = 0;
    for (const aggregate of aggregates.values()) {
      if (!aggregate.displayed || aggregate.rating === null) continue;
      ratingFractionSum += (aggregate.rating / scaleMax) * aggregate.reviewCount;
      ratingCount += aggregate.reviewCount;
    }

    return {
      groupsRun: groups.length,
      activeMembers: groups.reduce((sum, group) => sum + group.memberCount, 0),
      ratingFractionSum,
      ratingCount,
    };
  }

  async organizerIds(): Promise<readonly string[]> {
    return this.insights.primaryOrganizerIds();
  }
}
