import 'server-only';

/**
 * The Home Feed console's reads (`HOME-6`, `HOME-7`, PDD §7, feature map §40).
 *
 * ## The rules are read *resolved*, through the service the feed itself uses
 *
 * `GET /admin/feed/rules?region=` answers what one region actually resolves —
 * nine catalogued `config` keys after the brand > plan > region > global
 * cascade — rather than the raw rows. That is the difference between "the
 * global weight is 1" and "this region's feed is using 1", and the second is
 * the question an operator is asking. `takesEffectWithinSeconds` travels with
 * it because cached orderings are not swept: they expire, so a change is
 * visible after at most `orderCacheSeconds` and a screen that implied
 * otherwise would have somebody reloading a feed that is correctly stale.
 *
 * ## Two of the three screens have no write, and that is the design
 *
 * Featuring a product is `PUT /businesses/:id/products/:id/featured`, which
 * checks the owning plan's `masonry.featured.buy` limit — an administrator
 * flipping the column here would be placement with nothing paid. And the card
 * counters are a roll-up of `product_actions` in Cassandra; a console able to
 * edit them would be a console able to invent engagement.
 */

import {
  CardActionReportSchema,
  FeaturedProductRowSchema,
  FeedRulesSchema,
  MASONRY_GLOBAL_REGION,
  type CardActionColumn,
  type CardActionReport,
  type FeaturedProductRow,
  type FeedRules,
} from '@jeiger/contracts';
import { z } from 'zod';

import { queryString, readApi, type ReadResult } from '@/lib/server/read';

export type { CardActionColumn, CardActionReport, FeaturedProductRow, FeedRules };
export { MASONRY_GLOBAL_REGION };

/** The resolved rules plus how long a change takes to be felt. */
export type ResolvedFeedRules = FeedRules & { readonly takesEffectWithinSeconds: number };

const ResolvedFeedRulesSchema = FeedRulesSchema.extend({
  takesEffectWithinSeconds: z.int().min(1),
});

/**
 * The nine rules as one region resolves them.
 *
 * An empty or global region reads the platform-wide values. A two-letter code
 * reads that region's, which may differ on the five keys the API allows a
 * region to scope — the other four are platform-wide and naming a region
 * alongside one is a 400 rather than a silent no-op.
 */
export async function feedRules(region?: string): Promise<ReadResult<ResolvedFeedRules>> {
  const result = await readApi<unknown>(
    `/admin/feed/rules${queryString({
      region: region === undefined || region === MASONRY_GLOBAL_REGION ? undefined : region,
    })}`,
  );
  if (!result.ok) return result;

  const parsed = ResolvedFeedRulesSchema.safeParse(result.data);
  return parsed.success ? { ok: true, data: parsed.data } : { ok: false, reason: 'unavailable' };
}

export const FEATURED_PAGE_SIZE = 50;

/**
 * Everything holding paid masonry placement.
 *
 * Every status is listed, including archived and rejected. `products_featured_
 * check` should make that impossible — `CHECK (NOT featured OR status =
 * 'active')` — so a row here in any other status is a constraint that has been
 * escaped, and it is precisely the row this screen exists to surface.
 */
export async function featuredProducts(
  businessId?: string,
): Promise<ReadResult<{ items: FeaturedProductRow[]; total: number }>> {
  const result = await readApi<unknown>(
    `/admin/feed/featured-products${queryString({ businessId, limit: FEATURED_PAGE_SIZE })}`,
  );
  if (!result.ok) return result;

  const parsed = z
    .object({ items: z.array(FeaturedProductRowSchema), total: z.number() })
    .safeParse(result.data);
  return parsed.success ? { ok: true, data: parsed.data } : { ok: false, reason: 'unavailable' };
}

export const CARD_ACTION_PAGE_SIZE = 25;

/** `HOME-6`'s seven counters, summed, and the products carrying the most. */
export async function cardActions(
  sortBy?: CardActionColumn,
): Promise<ReadResult<CardActionReport>> {
  const result = await readApi<unknown>(
    `/admin/feed/card-actions${queryString({ sortBy, limit: CARD_ACTION_PAGE_SIZE })}`,
  );
  if (!result.ok) return result;

  const parsed = CardActionReportSchema.safeParse(result.data);
  return parsed.success ? { ok: true, data: parsed.data } : { ok: false, reason: 'unavailable' };
}
