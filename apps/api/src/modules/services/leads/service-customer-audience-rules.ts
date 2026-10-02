/**
 * `service_customers` — an enterprise audience rule the services module answers (P101g · `ADS-3`; ADR-145 §1).
 *
 * A viewer matches when a quote request of theirs reached one of the
 * organization's active locations inside the window, whatever the listing did
 * with it.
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
import { ServicesStore } from '../services.store.js';

const DAY_MS = 86_400_000;

@Injectable()
export class ServiceCustomerAudienceRules implements AudienceRuleResolver, OnModuleInit {
  readonly kinds = ['service_customers'] as const;

  constructor(
    private readonly store: ServicesStore,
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
    if (rule.kind !== 'service_customers')
      throw new Error(`The services module does not answer "${rule.kind}".`);
    if (viewer.userId === null) return false;
    return this.store.requestedQuoteSince(
      viewer.userId,
      scope.locationIds,
      new Date(now.getTime() - rule.withinDays * DAY_MS),
    );
  }
}
