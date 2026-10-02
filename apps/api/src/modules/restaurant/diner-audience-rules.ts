/**
 * `diners` — an enterprise audience rule the restaurant module answers (P101g · `ADS-3`; ADR-145 §1).
 *
 * A viewer matches when a reservation of theirs at one of the organization's
 * active locations arrived, was seated or completed inside the window, or a
 * waitlist party of theirs was seated there. A booking that never happened is
 * not a visit, and nothing about where anybody was is read beyond that.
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
} from '../ads/audiences/audience-rule.registry.js';
import { RestaurantStore } from './restaurant.store.js';

const DAY_MS = 86_400_000;

@Injectable()
export class DinerAudienceRules implements AudienceRuleResolver, OnModuleInit {
  readonly kinds = ['diners'] as const;

  constructor(
    private readonly store: RestaurantStore,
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
    if (rule.kind !== 'diners')
      throw new Error(`The restaurant module does not answer "${rule.kind}".`);
    if (viewer.userId === null) return false;
    return this.store.visitedSince(
      viewer.userId,
      scope.locationIds,
      new Date(now.getTime() - rule.withinDays * DAY_MS),
    );
  }
}
