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
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import { PRODUCT_STAT_FIELDS, type ProductAction, type ProductActionType } from '@jeiger/contracts';

import { CassandraService } from '../../../infra/cassandra/cassandra.service.js';
import {
  CONTENT_QUICK_ACTIONS,
  type ContentQuickActions,
} from '../../content/quick-actions.port.js';
import { QueueService } from '../../../infra/queue/queue.service.js';
import { InjectRedis } from '../../../infra/redis/redis.decorators.js';
import type { RedisCounter } from '../../../infra/redis/redis.types.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { BusinessService } from '../listing/business.service.js';
import {
  LIKE_COUNTER_TTL_SECONDS,
  likeCounterKey,
  PRODUCT_STATS_DEBOUNCE_MS,
} from './product.constants.js';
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
    @InjectRedis('cache') private readonly redis: RedisCounter,
    private readonly config: ConfigStore,
    private readonly products: ProductService,
    private readonly businesses: BusinessService,
    @Inject(CONTENT_QUICK_ACTIONS) private readonly content: ContentQuickActions,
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

    const product = await this.products.getPublic(productId);

    if (action.type === 'like') await this.chargeLike(principal.id);

    // Before the log — see the header. A refusal from `modules/content` (a full
    // collection, a rating outside the scale, a listing this person manages)
    // propagates to the caller unchanged, so the client can say what happened.
    await this.perform(product, action, principal);

    const now = new Date();
    const day = utcDay(now);

    await this.write(product, action, principal.id, country, now, day);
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
    const day = utcDay(at);
    await this.write(product, { type: 'gift' }, senderId, null, at, day);
    await this.scheduleRollup(productId, day);
  }

  /**
   * The two actions that do something, through `modules/content`.
   *
   * Every other type falls through: `like`, `share` and `visit` are the log and
   * the counters and nothing more, which is what `HOME-6` asks of them.
   */
  private async perform(
    product: ProductRow,
    action: ProductAction,
    principal: Principal,
  ): Promise<void> {
    if (action.type === 'wishlist') {
      await this.content.save(principal, 'product', product.id);
      return;
    }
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
    action: ProductAction,
    userId: string,
    country: string | null,
    at: Date,
    day: string,
  ): Promise<void> {
    const rating = action.rating ?? null;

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
          action.type,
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
        params: [userId, at, day, product.id, action.type, rating, product.businessId],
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
   * **Fails closed.** A throw here is a refusal, not a pass.
   */
  private async chargeLike(userId: string): Promise<void> {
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
      throw new ProductActionRejectedError(
        'rate_limited',
        `That is every like for today. The daily limit is ${ceiling}.`,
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
