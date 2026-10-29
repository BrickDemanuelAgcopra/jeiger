/**
 * What the product catalogue erases and exports for one person (`AUTH-6`).
 *
 * **Only the card actions.** A product is a business's catalogue entry, not
 * personal data about anyone — the same argument `BusinessDataRightsContributor`
 * makes for the listing itself, and it applies more plainly here: a person who
 * held a business role and wrote its products was acting for the business. The
 * products stay with the business, which stays as an unclaimed listing.
 *
 * What *is* personal is `product_action_log`: which products this person liked,
 * wishlisted, rated, shared and visited, minute by minute. That is a browsing
 * history, and it is theirs.
 *
 * ## This is why `product_actions_by_user` exists
 *
 * Cassandra deletes only by primary key, and the log's key is
 * `((product_id, day), ts, action_id)` — the *product*, not the person. Without
 * a second table keyed by `user_id` there would be no way to find a person's
 * rows at all, and erasure would silently leave every one of them. CLAUDE.md
 * names that failure exactly ("a module absent from `api-worker.module.ts` is a
 * module whose rows survive an erasure, silently"), and it applies to a missing
 * *access path* just as much as to a missing registration.
 *
 * So `erase` reads the person's own partition, deletes the log row each entry
 * names, and drops the partition last. In that order: a failure halfway leaves
 * entries that still point at the rows they have not reached, so a retry
 * finishes the job. Dropping the partition first would leave orphaned log rows
 * nothing could ever find again — the one outcome that is not recoverable.
 *
 * ## Deletes are per row, and that is accepted
 *
 * There is no `WHERE user_id = ?` to issue. A person with a long history costs
 * one delete per action, batched. That is the price of the access path being
 * the only thing that makes the obligation satisfiable, and erasure is a
 * background job with a legal deadline measured in days rather than
 * milliseconds.
 *
 * ## And `product_likes` (TASK-181 · q1292)
 *
 * A like is a Postgres row now, one per person per product, and it is as
 * personal as the log. Erased after the log — a failure in the Cassandra half
 * leaves the likes for the retry, and the likes are one indexed statement —
 * and exported beside the card actions.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';

import { CassandraService } from '../../../infra/cassandra/cassandra.service.js';
import { DataRightsRegistry } from '../../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../../infra/data-rights/data-rights.types.js';
import { ProductLikeStore } from './product-like.store.js';

/** One recorded card action, as an export renders it. */
export interface ProductActionExport {
  readonly at: string;
  readonly productId: string;
  readonly businessId: string | null;
  readonly type: string;
  readonly rating: number | null;
}

export interface ProductExportSection {
  readonly cardActions: ProductActionExport[];
  /** The products this person likes now, and since when. */
  readonly likes: { readonly productId: string; readonly likedAt: string }[];
}

/** Rows deleted per statement batch. Bounded so one batch cannot time out. */
const DELETE_BATCH = 50;

/** Most recent actions an export carries. Beyond this it is a data dump, not a record. */
const EXPORT_LIMIT = 5_000;

@Injectable()
export class ProductDataRightsContributor implements OnModuleInit {
  constructor(
    private readonly cassandra: CassandraService,
    private readonly registry: DataRightsRegistry,
    private readonly likes: ProductLikeStore,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'product',
      erase: async (userId) => this.erase(userId),
      exportFor: async (userId) => this.exportFor(userId),
    });
  }

  private async erase(userId: string): Promise<ErasureOutcome> {
    const core = this.cassandra.for('core');

    const entries = await core.rows(
      `SELECT ts, action_id, day, product_id FROM product_actions_by_user WHERE user_id = ?`,
      [userId],
    );

    // The log rows first, in bounded batches. Each is addressed by its full
    // primary key, which is the only way Cassandra deletes one.
    let removed = 0;
    for (let index = 0; index < entries.length; index += DELETE_BATCH) {
      const slice = entries.slice(index, index + DELETE_BATCH);
      // oxlint-disable-next-line no-await-in-loop -- batches are deliberately sequential
      await core.batch(
        slice.map((entry) => ({
          query: `DELETE FROM product_action_log
                   WHERE product_id = ? AND day = ? AND ts = ? AND action_id = ?`,
          params: [
            entry.get('product_id'),
            entry.get('day'),
            entry.get('ts'),
            entry.get('action_id'),
          ],
        })),
      );
      removed += slice.length;
    }

    // The index partition last — see the header. One statement: this *is* a
    // partition delete, because `user_id` is the whole partition key.
    await core.execute(`DELETE FROM product_actions_by_user WHERE user_id = ?`, [userId]);

    const likes = await this.likes.deleteLikesBy(userId);

    return {
      removed: {
        product_action_log: removed,
        product_actions_by_user: entries.length,
        product_likes: likes,
      },
    };
  }

  private async exportFor(userId: string): Promise<ProductExportSection> {
    const [rows, likes] = await Promise.all([
      this.cassandra.for('core').rows(
        `SELECT ts, product_id, business_id, type, rating
             FROM product_actions_by_user WHERE user_id = ? LIMIT ?`,
        [userId, EXPORT_LIMIT],
      ),
      this.likes.likesBy(userId),
    ]);

    return {
      cardActions: rows.map((row) => {
        const at = row.get('ts');
        const rating = row.get('rating');
        return {
          at: (at instanceof Date ? at : new Date(0)).toISOString(),
          productId: String(row.get('product_id')),
          businessId: asString(row.get('business_id')),
          type: String(row.get('type')),
          rating: typeof rating === 'number' ? rating : null,
        };
      }),
      likes: likes.map((like) => ({
        productId: like.productId,
        likedAt: like.createdAt.toISOString(),
      })),
    };
  }
}

function asString(value: unknown): string | null {
  return value === null || value === undefined ? null : String(value);
}
