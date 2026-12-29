/**
 * `ORGANIZATION_LOCATIONS` — what other modules may know about enterprise
 * organizations (P101b · `ADS-3`; ADR-142). They may not read
 * `organization_locations`; the business module answers three questions and
 * nothing else:
 *
 * - **which organization a listing is an active location of now**, while that
 *   organization is active — a feed hears a listing's events only then, so a
 *   location that left is never fed (`modules/notification/webhooks`);
 * - **its active locations**, with their names and store codes — the
 *   multi-location survey figures (`modules/restaurant/surveys`) — and their
 *   public phone, where a call-tracking number forwards (P101d · ADR-144);
 * - **an organization's own facts** — its name, status and founder: the
 *   enterprise ads module's advertiser (P101c · ADR-143), which serves nothing
 *   for a suspended brand and asks `enterprise.ads` of the founder's plan;
 * - **which organization each listing belonged to during a span** — the
 *   analytics roll-up's parent subject (`modules/analytics`), the
 *   `NETWORK_ANALYTICS` shape: a membership that overlapped the span counts,
 *   the latest one when a listing moved inside it, whatever the organization's
 *   status — a suspended brand's figures are still its own.
 */

export const ORGANIZATION_LOCATIONS = Symbol.for('jeiger:business:organization-locations');

export interface OrganizationLocationFacts {
  readonly businessId: string;
  /** `null` when the listing is gone. */
  readonly name: string | null;
  readonly storeCode: string | null;
  /**
   * P101d · the phone the listing shows the public (E.164), or `null`: where a
   * call to an advertiser's tracking number for this location is forwarded.
   */
  readonly phone: string | null;
}

import type { OrganizationStatus } from '@jeiger/contracts';

/** P101c · an organization as the enterprise ads module sees it. */
export interface OrganizationFacts {
  readonly id: string;
  readonly name: string;
  readonly status: OrganizationStatus;
  /** The founder, whose plan sells `enterprise.ads`; `null` once erased (q971). */
  readonly ownerUserId: string | null;
}

export interface OrganizationLocationsPort {
  /** P101c · the organization's facts, or `null` for an unknown id. */
  organizationOf(organizationId: string): Promise<OrganizationFacts | null>;
  /** The active organization this listing is an active location of now, or `null`. */
  activeOrganizationOf(businessId: string): Promise<string | null>;
  /** The organization's active locations, oldest first. Empty for an unknown id. */
  activeLocationsOf(organizationId: string): Promise<readonly OrganizationLocationFacts[]>;
  /** businessId → organizationId, for memberships overlapping `[from, until)`. */
  organizationsOfBusinessesDuring(from: Date, until: Date): Promise<ReadonlyMap<string, string>>;
  /**
   * TASK-337 · the listings that were this organization's locations on each UTC
   * day of `[from, until)`, by the rule `organizationsOfBusinessesDuring`
   * applies to one day — so a per-location figure sums to the organization's.
   */
  locationDaysOf(
    organizationId: string,
    from: Date,
    until: Date,
  ): Promise<readonly OrganizationLocationDays[]>;
  /** TASK-337 · the organization's location groups and their members. */
  locationGroupsOf(organizationId: string): Promise<readonly OrganizationLocationGroupFacts[]>;
}

export interface OrganizationLocationDays {
  readonly businessId: string;
  /** `null` when the listing is gone. */
  readonly name: string | null;
  /** UTC days, `YYYY-MM-DD`. */
  readonly days: readonly string[];
}

export interface OrganizationLocationGroupFacts {
  readonly id: string;
  readonly name: string;
  readonly businessIds: readonly string[];
}
