/**
 * `reviewers` — an enterprise audience rule the content module answers (P101g · `ADS-3`; ADR-145 §1).
 *
 * A viewer matches when they published a review of one of the organization's
 * active locations inside the window. A removed or pending review is not
 * evidence, and an erased account has no reviews left to ask about.
 *
 * Asked about one signed-in viewer at a serve, and never about anybody else:
 * the registry hands it nothing to enumerate. Registered only where the ads
 * module is composed (`api-core`, `api-worker`); the indexer has none.
 */

import { Injectable, Optional, type OnModuleInit } from '@nestjs/common';
import type { AdAudienceRule } from '@jeiger/contracts';

import {
  AudienceRuleRegistry,
  type AudienceRuleResolver,
  type AudienceScope,
  type AudienceViewer,
} from '../../ads/audiences/audience-rule.registry.js';
import { ReviewStore } from './review.store.js';

const DAY_MS = 86_400_000;

@Injectable()
export class ReviewerAudienceRules implements AudienceRuleResolver, OnModuleInit {
  readonly kinds = ['reviewers'] as const;

  constructor(
    private readonly store: ReviewStore,
    @Optional() private readonly registry?: AudienceRuleRegistry,
  ) {}

  onModuleInit(): void {
    this.registry?.register(this);
  }

  async matches(
    rule: AdAudienceRule,
    viewer: AudienceViewer,
    scope: AudienceScope,
    now: Date,
  ): Promise<boolean> {
    if (rule.kind !== 'reviewers')
      throw new Error(`The content module does not answer "${rule.kind}".`);
    if (viewer.userId === null) return false;
    return this.store.publishedBusinessReviewSince(
      viewer.userId,
      scope.locationIds,
      new Date(now.getTime() - rule.withinDays * DAY_MS),
    );
  }
}
