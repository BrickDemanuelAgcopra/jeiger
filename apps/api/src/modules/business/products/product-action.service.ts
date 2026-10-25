/**
 * The masonry card actions — `HOME-3`, PDD §7 step 4.
 *
 * "Card actions POST to `/products/:id/actions` with
 * `{type: like|wishlist|rate|gift|create_event}`; writes go to Cassandra
 * `product_action_log` and aggregate counters in Postgres via a debounced job."
 * This is that sentence, and the four parts of it are worth taking one at a
 * time.
 *
 * ## Recording an action is not performing it
 *
 * P20 owns the log and the counters. The *effects* belong to the modules that
 * own them: `create_event` is P23's pre-filled draft and `gift` is P76's Stripe
 * flow — which is why `gift` is refused here by name rather than silently
 * logged, since logging a gift nobody can pay for would put a number on a
 * dashboard that means nothing.
 *
 * **P22 supplied the other two.** A `wishlist` is now a collection entry and a
 * `rate` is now a review, both through `CONTENT_QUICK_ACTIONS` — a two-method
 * port `modules/content` exports, so this module performs neither itself and
 * reads none of its tables. The port is synchronous rather than an event
 * because both can *refuse*: a wishlist tap that silently hit a collection
 * limit would leave a filled heart on a card that was never saved, and a rating
 * outside the configured scale has to be a 400 on the request that sent it.
 *
 * The effect runs **before** the log, and the ordering is the point. The log is
 * the record of the tap and the collection or review row is the record of the
 * effect; if the effect is refused there was no tap to record, and a counter
 * that moved for an action the user was told had failed is a number that means
 * nothing. A failure the *other* way — effect written, log lost — costs an
 * engagement metric, which is the cheaper of the two.
 *
 * ## Two Cassandra tables, in one batch, and the second is not a convenience
 *
 * Cassandra deletes only by primary key, and the log's key is the *product*.
 * So `product_actions_by_user` is what makes `AUTH-6` erasure possible at all —
 * without it a person's rows would survive an erasure silently, which CLAUDE.md
 * names as the failure mode to design against. See the migration's header.
 *
 * The batch is **unlogged**: atomicity across the two partitions would cost a
 * coordinator round trip on the hottest path in the system, and the failure it
 * would prevent is a like counted but not attributed — a miscount in an
 * engagement metric, not a lost payment.
 *
 * ## The debounce is the job id, not a timer
 *
 * `QueueService.add` turns an `idempotencyKey` into a BullMQ job id, and BullMQ
 * refuses a second job with an id that already exists. So a delayed job keyed
 * `product-stats:<productId>:<day>` collapses a burst of a thousand likes into
 * one roll-up: the first action schedules it, the next nine hundred and
 * ninety-nine are no-ops, and the job runs once when the window closes. No
 * timer, no in-process state, and it works the same across every replica —
 * which an in-memory debounce would not.
 *
 * ## Failure policy, which differs by part on purpose
 *
 * - The **Cassandra write** is the record. If it fails the caller is told, so a
 *   client can retry rather than believe a like landed.
 * - The **enqueue** is best-effort and logged. The action is already durable;
 *   a lost job costs a stale counter until the next action on that product
 *   schedules another, and failing a person's like because a queue blinked
 *   would be the worse outcome.
 * - The **like ceiling** fails **closed**, as `QuotaService` does. It is an
 *   anti-spam control, and a control that opens when its store is unreachable
 *   is a control an attacker can arrange to be absent.
 *
 * ## Like and Wishlist are toggles (TASK-181 · PRD §12 q1292)
 *
 * `PUT|DELETE /products/:id/like` and `…/wishlist` set the viewer's state, and
 * both are idempotent in their side effects, not only in their end state: a
 * like is a `product_likes` row, and the ceiling is spent, and a log row
 * written, only when the row is **new**. Only the insert is transactional:
 * the charge (Redis) and the log row (Cassandra) run inside its callback, so
 * a refusal or a failed log write rolls the row back and a retry starts
 * clean — but neither store takes part in the transaction. So a unit charged
 * for a like that is then not kept is handed back (`decr`), and a refusal
 * over the ceiling hands back the unit its own `incr` took (TASK-183). One
 * gap is accepted: a log row written just before a failed commit stays, an
 * engagement miscount rather than a lost or double-spent unit. Taking one back writes an
 * `unlike` / `unwishlist` log row (`PRODUCT_REVERSAL_LOG_TYPES`), which the
 * roll-up skips: `product_stats` stays the tap totals `HOME-6` charts, and the
 * counts a card shows are people — {@link ProductActionService.viewFor}.
 *
 * `POST /products/:id/actions` keeps working for old clients (`v0.7.6`'s
 * phone): its `like` and `wishlist` are the idempotent add.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  PRODUCT_REVERSAL_LOG_TYPES,
  PRODUCT_STAT_FIELDS,
  type ProductAction,
  type ProductActionType,
  type ProductLikeResult,
  type ProductRatingResult,
  type ProductReversalLogType,
  type ProductViewerState,
  type ProductViewerStatePage,
  type ProductViewFields,
  type ProductWishlistResult,
} from '@jeiger/contracts';

import { CassandraService } from '../../../infra/cassandra/cassandra.service.js';
import {
  CONTENT_QUICK_ACTIONS,
  type ContentQuickActions,
} from '../../content/quick-actions.port.js';
import { QueueService } from '../../../infra/queue/queue.service.js';
import { InjectRedis } from '../../../infra/redis/redis.decorators.js';
import type { RedisCounter, RedisQuotaCounter } from '../../../infra/redis/redis.types.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { BusinessService } from '../listing/business.service.js';
import {
  LIKE_COUNTER_TTL_SECONDS,
  likeCounterKey,
  PRODUCT_STATS_DEBOUNCE_MS,
} from './product.constants.js';
import { ProductLikeStore } from './product-like.store.js';
import { ProductService } from './product.service.js';
import type { Principal } from '../../identity/identity.types.js';
import type { ProductRow } from './entities/product.entity.js';

/** A refusal the caller can act on. */
export class ProductActionRejectedError extends Error {
  constructor(
    readonly reason: 'not_found' | 'not_yet' | 'rate_limited' | 'no_url',
    message: string,
  ) {
    super(message);
    this.name = 'ProductActionRejectedError';
  }
}

/** What the endpoint answers with. `url` is present only for a `visit`. */
export interface ProductActionResult {
  readonly recorded: true;
  readonly type: ProductActionType;
  /** `HOME-2`'s Visit Site target, resolved and already moderated. */
  readonly url?: string;
}

/**
 * Action types this route does not take. `gift` is a payment (P76): it is sent
 * through `POST /gifts`, and counted here by {@link ProductActionService.recordGift}
 * only once it has been paid for.
 */
const DEFERRED: Partial<Record<ProductActionType, string>> = {
  gift: 'A gift is sent through POST /gifts; it is counted here once it has been paid for.',
};

@Injectable()
export class ProductActionService {
  private readonly logger = new Logger(ProductActionService.name);

  constructor(
    private readonly cassandra: CassandraService,
    private readonly queues: QueueService,
    // `decr` too, to hand a unit back (TASK-183): the cache client is ioredis.
    @InjectRedis('cache') private readonly redis: RedisCounter & Pick<RedisQuotaCounter, 'decr'>,
    private readonly config: ConfigStore,
    private readonly products: ProductService,
    private readonly businesses: BusinessService,
    @Inject(CONTENT_QUICK_ACTIONS) private readonly content: ContentQuickActions,
    private readonly likes: ProductLikeStore,
  ) {}

  /**
   * Record one card action.
   *
   * The product is resolved through `getPublic`, so an action against a draft,
   * an archived product or one whose listing has not cleared the §8 queue is a
   * 404 — the same answer the card itself would give. Without that, the counter
   * on an unpublished product would be a way to find out it exists.
   */
  async record(
    productId: string,
    action: ProductAction,
    principal: Principal,
    country: string | null,
  ): Promise<ProductActionResult> {
    const deferred = DEFERRED[action.type];
    if (deferred !== undefined) throw new ProductActionRejectedError('not_yet', deferred);

    // Old clients' like and wishlist are the idempotent add (q1292).
    if (action.type === 'like') {
      await this.setLike(productId, principal, country, true);
      return { recorded: true, type: action.type };
    }
    if (action.type === 'wishlist') {
      await this.setWishlist(productId, principal, country, true);
      return { recorded: true, type: action.type };
    }

    const product = await this.products.getPublic(productId);

    // Before the log — see the header. A refusal from `modules/content` (a full
    // collection, a rating outside the scale, a listing this person manages)
    // propagates to the caller unchanged, so the client can say what happened.
    await this.perform(product, action, principal);

    const now = new Date();
    const day = utcDay(now);

    await this.write(product, action.type, action.rating ?? null, principal.id, country, now);
    await this.scheduleRollup(productId, day);

    const url = action.type === 'visit' ? await this.visitUrl(product) : undefined;
    return { recorded: true, type: action.type, ...(url === undefined ? {} : { url }) };
  }

  /**
   * Count a gift that was paid for (P76 · `HOME-6` "per-product … gifts").
   *
   * Called by `ProductGiftListener` on `gift.updated` with `change: 'sent'` —
   * the moment the money arrived, not the moment somebody opened the sheet,
   * so the counter is gifts rather than intentions. The same two log rows and
   * the same debounced roll-up as a tap. A product archived since the gift was
   * bought is still counted: the gift happened.
   */
  async recordGift(productId: string, senderId: string, at = new Date()): Promise<void> {
    const product = await this.products.get(productId).catch(() => null);
    if (product === null) return;
    await this.write(product, 'gift', null, senderId, null, at);
    await this.scheduleRollup(productId, utcDay(at));
  }

  /**
   * `PUT|DELETE /products/:id/like` — set the viewer's like (q1292).
   *
   * Liking needs a live product. Un-liking does not: a like on a product that
   * has since been archived must still be removable, so the row is deleted
   * first and the product is looked up only for the log — and when there was no
   * row, through `getPublic`, so the answer about a product nobody may see is
   * still a 404.
   */
  async setLike(
    productId: string,
    principal: Principal,
    country: string | null,
    on: boolean,
  ): Promise<ProductLikeResult> {
    const now = new Date();
    if (on) {
      const product = await this.products.getPublic(productId);
      let charged: string | null = null;
      let added: boolean;
      try {
        added = await this.likes.transaction(async (manager) => {
          if (!(await this.likes.like(product.id, principal.id, manager))) return false;
          // Inside the callback: a refusal, or a log write that fails, rolls the
          // row back — so the like is not kept and a retry starts clean.
          charged = await this.chargeLike(principal.id);
          await this.write(product, 'like', null, principal.id, country, now);
          return true;
        });
      } catch (error) {
        // The like was not kept, so the unit it was charged is handed back.
        if (charged !== null) await this.refundLike(charged);
        throw error;
      }
      if (added) await this.scheduleRollup(product.id, utcDay(now));
      return { liked: true, likeCount: await this.likes.count(product.id) };
    }

    const removed = await this.likes.transaction(async (manager) => {
      if (!(await this.likes.unlike(productId, principal.id, manager))) return false;
      await this.logReversal(
        productId,
        PRODUCT_REVERSAL_LOG_TYPES.like,
        principal.id,
        country,
        now,
      );
      return true;
    });
    if (!removed) await this.products.getPublic(productId);
    return { liked: false, likeCount: await this.likes.count(productId) };
  }

  /**
   * `PUT|DELETE /products/:id/wishlist` — the viewer's default Wishlist
   * (q1292), through `modules/content` so a full collection still refuses and
   * the collection page shows the change.
   */
  async setWishlist(
    productId: string,
    principal: Principal,
    country: string | null,
    on: boolean,
  ): Promise<ProductWishlistResult> {
    const now = new Date();
    if (on) {
      const product = await this.products.getPublic(productId);
      if (await this.content.save(principal, 'product', product.id)) {
        await this.write(product, 'wishlist', null, principal.id, country, now);
        await this.scheduleRollup(product.id, utcDay(now));
      }
      return {
        wished: true,
        wishlistCount: await this.content.wishlistCount('product', product.id),
      };
    }

    if (await this.content.unsave(principal, 'product', productId)) {
      await this.logReversal(
        productId,
        PRODUCT_REVERSAL_LOG_TYPES.wishlist,
        principal.id,
        country,
        now,
      );
    } else {
      await this.products.getPublic(productId);
    }
    return {
      wished: false,
      wishlistCount: await this.content.wishlistCount('product', productId),
    };
  }

  /**
   * `PUT /products/:id/rating` — the caller's one rating, an upsert of their
   * review as the card's Rate always was. The scale is `review.rating_scale_max`,
   * which `modules/content` checks.
   */
  async rate(
    productId: string,
    principal: Principal,
    country: string | null,
    rating: number,
  ): Promise<ProductRatingResult> {
    await this.record(productId, { type: 'rate', rating }, principal, country);
    return { myRating: rating };
  }

  /**
   * `GET /products/viewer-state` — the viewer's like, Wishlist and rating for a
   * page of cards, three queries whatever the page size. Ids are answered in the
   * order asked, once each. An id that is not a live product answers what this
   * person did to it, which is theirs to know, and nothing about anybody else.
   */
  async viewerState(
    principal: Principal,
    productIds: readonly string[],
  ): Promise<ProductViewerStatePage> {
    const ids = [...new Set(productIds)];
    const [items, ratingScaleMax] = await Promise.all([
      this.stateOf(principal, ids),
      this.config.get('review.rating_scale_max'),
    ]);
    return { items, ratingScaleMax };
  }

  /**
   * What `GET /products/:id` adds: the people counts, the scale, and — signed in
   * — the viewer's own state. A visitor gets no viewer fields at all.
   */
  async viewFor(productId: string, principal: Principal | null): Promise<ProductViewFields> {
    const [likeCount, wishlistCount, ratingScaleMax, mine] = await Promise.all([
      this.likes.count(productId),
      this.content.wishlistCount('product', productId),
      this.config.get('review.rating_scale_max'),
      principal === null ? Promise.resolve([]) : this.stateOf(principal, [productId]),
    ]);
    const [state] = mine;
    return {
      likeCount,
      wishlistCount,
      ratingScaleMax,
      ...(state === undefined
        ? {}
        : { liked: state.liked, wished: state.wished, myRating: state.myRating }),
    };
  }

  private async stateOf(
    principal: Principal,
    ids: readonly string[],
  ): Promise<ProductViewerState[]> {
    if (ids.length === 0) return [];
    const [liked, wished, ratings] = await Promise.all([
      this.likes.likedAmong(principal.id, ids),
      this.content.wishedAmong(principal, 'product', ids),
      this.content.ratingsAmong(principal, 'product', ids),
    ]);
    return ids.map((productId) => ({
      productId,
      liked: liked.has(productId),
      wished: wished.has(productId),
      myRating: ratings.get(productId) ?? null,
    }));
  }

  /**
   * The log row for a like or a save taken back.
   *
   * `products.get` rather than `getPublic` for the row's business and category:
   * the product may have been archived since, and the change still happened.
   */
  private async logReversal(
    productId: string,
    type: ProductReversalLogType,
    userId: string,
    country: string | null,
    at: Date,
  ): Promise<void> {
    const product = await this.products.get(productId).catch(() => null);
    /* c8 ignore next -- a row named a product that no longer exists at all. */
    if (product === null) return;
    await this.write(product, type, null, userId, country, at);
  }

  /**
   * The rating's effect, through `modules/content`. `like` and `wishlist` never
   * reach here — {@link ProductActionService.record} hands them to the toggles —
   * and `share`, `visit` and `create_event` are the log and the counters and
   * nothing more, which is what `HOME-6` asks of them.
   */
  private async perform(
    product: ProductRow,
    action: ProductAction,
    principal: Principal,
  ): Promise<void> {
    if (action.type === 'rate') {
      // `ProductActionSchema` has already refused a `rate` with no rating, and
      // the controller applies it — this is the type narrowing, not a check.
      /* c8 ignore next */
      if (action.rating === undefined) return;
      await this.content.rate(principal, 'product', product.id, action.rating);
    }
  }

  /**
   * The two log rows, in one unlogged batch.
   *
   * `now()` produces the `timeuuid` server-side rather than this process
   * generating one, so two API replicas whose clocks differ still order
   * consistently within a partition — and so the driver's `TimeUuid` never has
   * to leave `infra`. The same arrangement `ActivityTrailService` records.
   *
   * `business_id` and `category_id` are denormalised onto the row because
   * `HOME-6` asks for visualizations "by product, business, category, region,
   * time", and Cassandra cannot join.
   */
  private async write(
    product: ProductRow,
    type: ProductActionType | ProductReversalLogType,
    rating: number | null,
    userId: string,
    country: string | null,
    at: Date,
  ): Promise<void> {
    const day = utcDay(at);

    await this.cassandra.for('core').batch([
      {
        query: `INSERT INTO product_action_log (
                  product_id, day, ts, action_id, user_id, type, rating,
                  business_id, category_id, region
                ) VALUES (?, ?, ?, now(), ?, ?, ?, ?, ?, ?)`,
        params: [
          product.id,
          day,
          at,
          userId,
          type,
          rating,
          product.businessId,
          product.categoryId,
          country,
        ],
      },
      {
        query: `INSERT INTO product_actions_by_user (
                  user_id, ts, action_id, day, product_id, type, rating, business_id
                ) VALUES (?, ?, now(), ?, ?, ?, ?, ?)`,
        params: [userId, at, day, product.id, type, rating, product.businessId],
      },
    ]);
  }

  /**
   * Schedule the roll-up, or find one already scheduled.
   *
   * Best-effort by design — see the header. The job id is the debounce.
   */
  private async scheduleRollup(productId: string, day: string): Promise<void> {
    try {
      await this.queues.add(
        'product-stats',
        'roll-up',
        { productId, day },
        {
          idempotencyKey: `product-stats:${productId}:${day}`,
          delay: PRODUCT_STATS_DEBOUNCE_MS,
        },
      );
    } catch (error) {
      this.logger.warn(
        `could not schedule the counter roll-up for ${productId} on ${day}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }

  /**
   * The per-account daily like ceiling (`product.likes_per_user_per_day`).
   *
   * A fixed window keyed by the UTC date rather than a rolling one: the key is
   * self-expiring, there is no sorted set to trim, and the difference between
   * the two matters to a spammer and to nobody else.
   *
   * `incr` then `expire`, the arrangement `redis.types.ts` documents — the only
   * interleaving that matters is two callers racing the first increment of a
   * window, and both setting the same TTL is harmless.
   *
   * **Fails closed.** A throw here is a refusal, not a pass. A refusal over the
   * ceiling hands back the unit its `incr` took, so the counter stays the
   * number of likes kept (TASK-183).
   *
   * @returns the key charged, for {@link ProductActionService.refundLike}.
   */
  private async chargeLike(userId: string): Promise<string> {
    const ceiling = await this.config.get('product.likes_per_user_per_day');
    const key = likeCounterKey(userId, utcDay(new Date()));

    let used: number;
    try {
      used = await this.redis.incr(key);
      if (used === 1) await this.redis.expire(key, LIKE_COUNTER_TTL_SECONDS);
    } catch (error) {
      this.logger.error(
        `could not count likes for ${userId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      throw new ProductActionRejectedError(
        'rate_limited',
        'Likes are unavailable for a moment. Try again shortly.',
      );
    }

    if (used > ceiling) {
      await this.refundLike(key);
      throw new ProductActionRejectedError(
        'rate_limited',
        `That is every like for today. The daily limit is ${ceiling}.`,
      );
    }
    return key;
  }

  /**
   * Hand back one unit of the daily like ceiling. Best-effort: a refund that
   * fails costs the person one like for the rest of the UTC day, which is the
   * cheaper error than failing the request that is already failing.
   */
  private async refundLike(key: string): Promise<void> {
    try {
      await this.redis.decr(key);
    } catch (error) {
      this.logger.warn(
        `could not hand back a like on ${key}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }

  /**
   * Feature map §6's Visit Site target, and the click this endpoint tracks.
   *
   * The product's own URL when it has one, and the listing's website otherwise
   * — the feature map puts "Open business website / **detail page**" behind one
   * icon. Both were moderated against `product.url_policy` when they were
   * written, and the URL is returned rather than redirected to so the client
   * decides how to open it (a new tab on the web, an in-app browser on mobile)
   * and so this endpoint never becomes an open redirector.
   */
  private async visitUrl(product: ProductRow): Promise<string> {
    if (product.url !== null) return product.url;

    const business = await this.businesses.get(product.businessId);
    if (business.website == null || business.website.length === 0) {
      throw new ProductActionRejectedError(
        'no_url',
        'This product has no site to visit. The click was not recorded.',
      );
    }
    return business.website;
  }
}

/**
 * The UTC calendar day an action belongs to.
 *
 * UTC and not the viewer's zone, and not the business's either: it is the
 * partition key of a Cassandra table and the primary key of a Postgres row, so
 * "which day is it" has to have one answer for every replica and every reader.
 * A chart that wants local days re-buckets from these.
 */
export function utcDay(at: Date): string {
  return at.toISOString().slice(0, 10);
}

/** Which counter an action moves. Re-exported so the processor and the tests agree. */
export const statFieldFor = (type: ProductActionType) => PRODUCT_STAT_FIELDS[type];
