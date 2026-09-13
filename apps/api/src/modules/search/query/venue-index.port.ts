/**
 * `VENUE_INDEX` — the venue search `EVT-4` runs, answered from `business_index`
 * (PDD §11; P44).
 *
 * `SearchModule` exports the document registry and nothing else, and its header
 * gives the reason: a module that wants to *run* a search should call the same
 * HTTP surface everybody else does. The venue search is the exception that
 * reason does not cover. `GET /businesses/venues` is `modules/business`' own
 * route, and what it does with a hit is not render a card — it hydrates the
 * listing's authoritative price and capacity, re-applies `TAX-4`'s category
 * eligibility through `ModeEligibilityRegistry`, and attaches an availability
 * hint from bookings. None of that belongs in `modules/search`.
 *
 * So the port answers one question — "which venue-capable listings match, in
 * what order" — with ids. No source document leaves, so nothing downstream can
 * start trusting an index copy of a price.
 */

import type { Coordinates } from '@jeiger/contracts';

export interface VenueIndexQuery {
  readonly text?: string | undefined;
  readonly center?: Coordinates | undefined;
  readonly radiusKm?: number | undefined;
  readonly minCapacity?: number | undefined;
  readonly categoryId?: string | undefined;
  readonly limit: number;
}

export interface VenueIndexPort {
  /**
   * Matching listing ids, nearest first when there is a centre and most
   * relevant first otherwise. Throws when the index cannot answer; the caller
   * decides what an unreachable index means.
   */
  find(query: VenueIndexQuery): Promise<readonly string[]>;
}

export const VENUE_INDEX = Symbol.for('jeiger:search:venue-index');
