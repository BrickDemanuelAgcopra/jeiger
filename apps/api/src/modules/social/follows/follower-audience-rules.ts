/**
 * `followers` — an enterprise audience rule the social module answers (P101g · `ADS-3`; ADR-145 §1).
 *
 * A viewer matches while they follow one of the organization's active
 * locations (the rule's, or all of them). Following is the person's own,
 * public act, and unfollowing ends the match at once — nothing is copied.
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
import { FollowStore } from './follow.store.js';

@Injectable()
export class FollowerAudienceRules implements AudienceRuleResolver, OnModuleInit {
  readonly kinds = ['followers'] as const;

  constructor(
    private readonly store: FollowStore,
    @Optional() private readonly registry?: AudienceRuleRegistry,
  ) {}

  onModuleInit(): void {
    this.registry?.register(this);
  }

  async matches(
    rule: AdAudienceRule,
    viewer: AudienceViewer,
    scope: AudienceScope,
    _now: Date,
  ): Promise<boolean> {
    if (rule.kind !== 'followers')
      throw new Error(`The social module does not answer "${rule.kind}".`);
    if (viewer.userId === null) return false;
    return this.store.followsAny(viewer.userId, 'business', scope.locationIds);
  }
}
