/**
 * Derived parent subjects (P101b · `ADS-3`, q713's multi-location roll-ups;
 * ADR-142 §3): before a bucket's facts are written, every `business` fact of a
 * metric that lists `organization` is copied to the organization the listing
 * was a location of during that bucket (`withParentSubjectFacts`).
 *
 * One place rather than a tag in every source: each business metric is a flow
 * of acts at one listing, and a listing is a location of one organization at
 * a time (q957), so the organization's figure is its locations' sum — and a
 * business metric added later rolls up with no source edited. The membership
 * is read from the business module's port (`organization_locations`' own
 * `joined_at`/`ended_at`), never today's, so a recomputed day keeps the
 * locations it had. A failed read throws: the source's bucket is then recorded
 * as failed and read as stale, never as an organization with nothing.
 */

import { Inject, Injectable } from '@nestjs/common';
import { withParentSubjectFacts, type AnalyticsFactDraft } from '@jeiger/contracts';

import {
  ORGANIZATION_LOCATIONS,
  type OrganizationLocationsPort,
} from '../../business/organizations/organization-locations.port.js';

@Injectable()
export class AnalyticsParentSubjects {
  constructor(
    @Inject(ORGANIZATION_LOCATIONS) private readonly organizations: OrganizationLocationsPort,
  ) {}

  /** `facts`, plus their organizations' derived facts for `[from, until)`. */
  async expand(
    facts: readonly AnalyticsFactDraft[],
    from: Date,
    until: Date,
  ): Promise<AnalyticsFactDraft[]> {
    if (!facts.some((fact) => fact.subjectType === 'business')) return [...facts];
    const organizationOf = await this.organizations.organizationsOfBusinessesDuring(from, until);
    return withParentSubjectFacts(facts, organizationOf);
  }
}
