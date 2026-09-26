/**
 * `BUSINESS_PUBLIC_API` — the listings and products the public API may read
 * (P91 · `INT-1`, `MON-3`; ADR-118 §6).
 *
 * `modules/monetization` may not read `businesses` or `products` (CLAUDE.md's
 * module rule), and the public API is exactly the kind of caller that would
 * otherwise be tempted to: a list of listings with a cursor. So this module
 * owns the one thing that decides what "public" means — a **published** listing,
 * an **active** product on a published listing — and answers the complete
 * public record. Which fields of it a tier may see is the caller's decision
 * (`maskPublicRecord`), never this port's.
 *
 * Reads **throw** on a failed store rather than answering empty: an integrator
 * paging through listings must see an error, not a short last page that reads
 * as "that was everything" (the P65 rule for a read another module builds on).
 */

import type { PublicApiPlace, PublicApiProduct } from '@jeiger/contracts';

export const BUSINESS_PUBLIC_API = Symbol.for('jeiger:business:public-api');

export interface PublicPlacesQuery {
  /** Keyset: the last id of the previous page. */
  readonly after: string | null;
  readonly limit: number;
  readonly categoryId?: string | undefined;
  readonly locationId?: string | undefined;
}

export interface PublicProductsQuery {
  readonly after: string | null;
  readonly limit: number;
  readonly businessId?: string | undefined;
  readonly categoryId?: string | undefined;
}

export interface PublicPage<T> {
  readonly items: readonly T[];
  /** The id to pass as `after` for the next page; `null` on the last one. */
  readonly nextAfter: string | null;
}

export interface BusinessPublicApiPort {
  /** A published listing, or `null` — a draft, a suspended or a missing one alike. */
  place(id: string, now?: Date): Promise<PublicApiPlace | null>;
  places(query: PublicPlacesQuery, now?: Date): Promise<PublicPage<PublicApiPlace>>;
  /** An active product on a published listing, or `null`. */
  product(id: string): Promise<PublicApiProduct | null>;
  products(query: PublicProductsQuery): Promise<PublicPage<PublicApiProduct>>;
}
