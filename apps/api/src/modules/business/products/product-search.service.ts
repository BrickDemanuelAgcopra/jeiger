/**
 * `BIZ-3`'s Theme search — "feeds masonry and Theme search".
 *
 * Its own service rather than a method on `ProductService` for the reason
 * `VenueService` is separate from `BusinessService`: this is the one part of the
 * catalogue that **moves stores**. P21 replaces the body of {@link search} with
 * a query against `product_index`, and keeping it behind its own name means the
 * diff that does so touches one file and no caller — `ProductSearchQuery` and
 * `ProductSearchResult` are fixed in `@jeiger/contracts` precisely so P21, P23's
 * masonry and P43's event form all keep working through the swap.
 *
 * **`hasMore` is a fact, not a guess.** One extra row is fetched and dropped,
 * the arrangement `VenueService.search` uses. A `hasMore` computed as
 * "the page was full" is wrong exactly once per search — on the last page — and
 * that is the page an infinite scroll stops on.
 *
 * The visibility rule is enforced in SQL rather than here; see
 * `ProductStore.search`, which joins `businesses` so a product on a listing that
 * has not cleared the §8 queue is absent rather than merely unranked.
 */

import { Injectable } from '@nestjs/common';
import {
  DEFAULT_PAGE_SIZE,
  type ProductSearchQuery,
  type ProductSearchResult,
} from '@jeiger/contracts';

import { toProductSummary } from './product.presenter.js';
import { ProductStore } from './product.store.js';

@Injectable()
export class ProductSearchService {
  constructor(private readonly store: ProductStore) {}

  async search(query: ProductSearchQuery): Promise<ProductSearchResult> {
    const limit = query.limit ?? DEFAULT_PAGE_SIZE;
    const offset = query.offset ?? 0;

    // One extra, so `hasMore` is measured rather than inferred.
    const rows = await this.store.search(query, limit + 1, offset);
    const hasMore = rows.length > limit;

    return { items: rows.slice(0, limit).map(toProductSummary), hasMore };
  }
}
