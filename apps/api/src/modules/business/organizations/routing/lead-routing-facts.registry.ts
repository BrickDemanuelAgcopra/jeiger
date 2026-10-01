/**
 * `LeadRoutingFactsRegistry` — what the module that owns a lead knows about it
 * that a routing rule may ask (P101b · `ADS-3`; ADR-142 §1).
 *
 * The routing engine lives beside the organizations and may not read
 * `service_leads` or `service_projects`, and `modules/services` already
 * depends on this module — so the owner **registers** a contributor here, the
 * `BroadcastAudienceRegistry` shape: a dependency-free provider of the
 * `@Global()` business module, so every composition root resolves it.
 *
 * A source with nothing to add beyond its event's `businessId` (a receptionist
 * message, a customer's new thread) registers nothing; its category and
 * distance are unanswerable, and a rule that asks either passes it on.
 * A contributor that throws is a lead routed **without** those facts (the
 * conditions asking them do not match), never a lost lead: routing ends at
 * the fallback whatever happens.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { Coordinates, LeadRoutingSource } from '@jeiger/contracts';

export interface LeadSourceFacts {
  /** The listing the lead reached — checked against the event's. */
  readonly businessId: string;
  /** The lead's own category and its ancestors, if it has one. */
  readonly categoryPath: readonly string[] | null;
  /** The customer's rounded point, if the lead carries one. */
  readonly point: Coordinates | null;
}

export interface LeadRoutingFactsContributor {
  readonly source: LeadRoutingSource;
  /** `null` when the owner has no such lead. */
  factsOf(sourceId: string): Promise<LeadSourceFacts | null>;
}

@Injectable()
export class LeadRoutingFactsRegistry {
  private readonly logger = new Logger(LeadRoutingFactsRegistry.name);
  private readonly contributors = new Map<LeadRoutingSource, LeadRoutingFactsContributor>();

  /** Warn and replace on a duplicate: a module built twice in one root must not take it down (q717). */
  register(contributor: LeadRoutingFactsContributor): void {
    if (this.contributors.has(contributor.source)) {
      this.logger.warn(`lead routing facts for "${contributor.source}" registered twice; replaced`);
    }
    this.contributors.set(contributor.source, contributor);
  }

  get(source: LeadRoutingSource): LeadRoutingFactsContributor | undefined {
    return this.contributors.get(source);
  }
}
