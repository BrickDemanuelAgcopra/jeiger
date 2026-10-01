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
 *   multi-location survey figures (`modules/restaurant/surveys`);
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
}

export interface OrganizationLocationsPort {
  /** The active organization this listing is an active location of now, or `null`. */
  activeOrganizationOf(businessId: string): Promise<string | null>;
  /** The organization's active locations, oldest first. Empty for an unknown id. */
  activeLocationsOf(organizationId: string): Promise<readonly OrganizationLocationFacts[]>;
  /** businessId → organizationId, for memberships overlapping `[from, until)`. */
  organizationsOfBusinessesDuring(from: Date, until: Date): Promise<ReadonlyMap<string, string>>;
}
