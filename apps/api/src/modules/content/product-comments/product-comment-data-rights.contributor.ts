/**
 * Product comments under `AUTH-6` erasure and export (TASK-132 · `HOME-9`).
 *
 * ## Erasure
 *
 * - **Comments they wrote** lose their words and their author. A published one
 *   becomes a `deleted` tombstone, so other people's replies keep their place;
 *   a removed one keeps its status and the reason. Parents' reply counts are
 *   recomputed. Reported under `retained`: the row stays, nothing in it is theirs.
 * - **Likes they gave** are deleted and the like counts recomputed.
 * - **Removals they made** as a product's business keep the outcome and lose the id.
 *
 * Reports are Trust & Safety's (no local queue), and its contributor answers for them.
 *
 * ## Export
 *
 * Their comments with the words, and their likes.
 */

/* oxlint-disable no-await-in-loop -- one transaction manager is one connection */

import { Injectable, type OnModuleInit } from '@nestjs/common';

import { DataRightsRegistry } from '../../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../../infra/data-rights/data-rights.types.js';
import { ProductCommentStore } from './product-comment.store.js';

export interface ProductCommentExportSection {
  readonly comments: {
    readonly id: string;
    readonly productId: string;
    readonly parentId: string | null;
    readonly body: string | null;
    readonly status: string;
    readonly createdAt: string;
  }[];
  readonly likes: { readonly commentId: string; readonly likedAt: string }[];
}

@Injectable()
export class ProductCommentDataRightsContributor implements OnModuleInit {
  constructor(
    private readonly registry: DataRightsRegistry,
    private readonly store: ProductCommentStore,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'product-comments',
      erase: async (userId) => this.erase(userId),
      exportFor: async (userId) => this.exportFor(userId),
    });
  }

  private async erase(userId: string): Promise<ErasureOutcome> {
    return this.store.transaction(async (manager) => {
      const likedComments = await this.store.deleteLikesBy(userId, manager);
      for (const commentId of new Set(likedComments)) {
        await this.store.recountLikes(commentId, manager);
      }
      const { changed, parents } = await this.store.anonymiseAuthor(userId, manager);
      for (const parentId of parents) {
        await this.store.recountReplies(parentId, manager);
      }
      const removals = await this.store.forgetRemover(userId, manager);

      return {
        removed: { product_comment_likes: likedComments.length },
        retained: {
          product_comments_anonymised: changed,
          product_comment_removals_anonymised: removals,
        },
      };
    });
  }

  private async exportFor(userId: string): Promise<ProductCommentExportSection> {
    const [comments, likes] = await Promise.all([
      this.store.authoredBy(userId),
      this.store.likesBy(userId),
    ]);
    return {
      comments: comments.map((row) => ({
        id: row.id,
        productId: row.productId,
        parentId: row.parentId,
        body: row.body,
        status: row.status,
        createdAt: row.createdAt.toISOString(),
      })),
      likes: likes.map((row) => ({
        commentId: row.commentId,
        likedAt: row.createdAt.toISOString(),
      })),
    };
  }
}
