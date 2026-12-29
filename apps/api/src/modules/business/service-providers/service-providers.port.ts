/**
 * `SERVICE_PROVIDERS` — what `modules/services` needs to know about a listing
 * that takes Request-a-Quote leads (P80 · `SVC-1`; ADR-088).
 *
 * `services` may not read `businesses` or `business_categories`, and a lead is
 * about one: whether it is published, who owns it (the account whose plan
 * `can('raq')` is asked on), its categories (`TAX-4`'s step-3 input and what
 * Nearby Jobs matches a project against), its pin (where Nearby Jobs measures
 * from), its country (the region its rules resolve at) and its zone (its
 * appointment windows). The owner answers those in one batch and nothing
 * else: no descriptions, no hours, no attributes.
 */

import type { Coordinates } from '@jeiger/contracts';

export const SERVICE_PROVIDERS = Symbol.for('jeiger:business:service-providers');

export interface ServiceProviderFacts {
  readonly businessId: string;
  readonly name: string;
  /** Only a published listing may receive a lead or be booked. */
  readonly published: boolean;
  /**
   * TASK-266: an add's listing is `pending` from intake, and its owner may set
   * up add-ons (a floor, a menu) before it is live. Optional for hand-built facts.
   */
  readonly pendingReview?: boolean;
  /** Null for an unclaimed listing — nobody could answer a lead. */
  readonly ownerUserId: string | null;
  /** Primary first. */
  readonly categoryIds: readonly string[];
  readonly coordinates: Coordinates | null;
  /** ISO-3166-1 alpha-2 of the listing's location, when it resolves to one. */
  readonly country: string | null;
  /** The listing's IANA zone (its own, else its location's). */
  readonly timezone: string | null;
}

/** One published, claimed listing near a point (TASK-321). */
export interface NearbyServiceProvider {
  readonly businessId: string;
  /** For the consumer's link to the listing; the facts carry none. */
  readonly slug: string;
  readonly distanceKm: number;
}

export interface ServiceProvidersPort {
  /** Facts for each id that exists. A missing id is absent from the map. */
  describe(businessIds: readonly string[]): Promise<ReadonlyMap<string, ServiceProviderFacts>>;
  /**
   * TASK-321 · published, claimed listings filed under any of these
   * categories within `radiusKm` of a point, nearest first — what a consumer's
   * project is matched against, the mirror of Nearby Jobs. The owner filters
   * and pages its own table; nothing but the id, the address and the distance
   * leaves, and whether a listing takes leads is still asked of each.
   */
  near(input: {
    readonly point: Coordinates;
    readonly categoryIds: readonly string[];
    readonly radiusKm: number;
    readonly limit: number;
  }): Promise<readonly NearbyServiceProvider[]>;
}
