/**
 * Every read and write of `product_comments` and `product_comment_likes`.
 * Nothing outside this folder calls it.
 *
 * **Counts are recomputed, never incremented** (`recountReplies`,
 * `recountLikes`) in the transaction that moved them — the event comment
 * store's rule, for its reason: an increment is wrong the first time a
 * transaction retries or a moderator removes a reply, and wrong silently.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, In, IsNull, Not, type EntityManager } from 'typeorm';
import type { ProductCommentSort } from '@jeiger/contracts';

import { ProductCommentLikeRow, ProductCommentRow } from './entities/product-comment.entity.js';

export type NewProductComment = Pick<
  ProductCommentRow,
  'productId' | 'parentId' | 'rootId' | 'depth' | 'authorId' | 'byOwner' | 'body'
>;

export type ProductCommentPatch = Partial<
  Pick<ProductCommentRow, 'body' | 'status' | 'editedAt' | 'removedBy' | 'removalReason'>
>;

export interface ProductCommentRows {
  readonly rows: ProductCommentRow[];
  readonly total: number;
}

@Injectable()
export class ProductCommentStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  private manager(manager?: EntityManager): EntityManager {
    return manager ?? this.dataSource.manager;
  }

  transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(work);
  }

  /* ---------------------------------------------------------------- comments */

  async findById(id: string, manager?: EntityManager): Promise<ProductCommentRow | undefined> {
    return (
      (await this.manager(manager).getRepository(ProductCommentRow).findOne({ where: { id } })) ??
      undefined
    );
  }

  /** The row locked for the rest of the transaction. */
  async findForUpdate(id: string, manager: EntityManager): Promise<ProductCommentRow | undefined> {
    return (
      (await manager
        .getRepository(ProductCommentRow)
        .createQueryBuilder('comment')
        .setLock('pessimistic_write')
        .where('comment.id = :id', { id })
        .getOne()) ?? undefined
    );
  }

  async insert(row: NewProductComment, manager: EntityManager): Promise<ProductCommentRow> {
    const repository = manager.getRepository(ProductCommentRow);
    return repository.save(repository.create({ ...row, status: 'published' }));
  }

  async update(id: string, patch: ProductCommentPatch, manager: EntityManager): Promise<void> {
    await manager.getRepository(ProductCommentRow).update({ id }, patch);
  }

  async delete(id: string, manager: EntityManager): Promise<void> {
    await manager.getRepository(ProductCommentRow).delete({ id });
  }

  /** Whether any reply, tombstone or not, hangs off this comment. */
  async hasReplies(id: string, manager: EntityManager): Promise<boolean> {
    return (await manager.getRepository(ProductCommentRow).count({ where: { parentId: id } })) > 0;
  }

  /** A page of a product's top-level comments, leaving out these authors. */
  async topLevel(
    productId: string,
    options: {
      readonly sort: ProductCommentSort;
      readonly limit: number;
      readonly offset: number;
      readonly hiddenAuthors: readonly string[];
    },
  ): Promise<ProductCommentRows> {
    const query = this.manager()
      .getRepository(ProductCommentRow)
      .createQueryBuilder('comment')
      .where('comment.product_id = :productId', { productId })
      .andWhere('comment.parent_id IS NULL');
    if (options.hiddenAuthors.length > 0) {
      query.andWhere('(comment.author_id IS NULL OR comment.author_id NOT IN (:...hidden))', {
        hidden: options.hiddenAuthors,
      });
    }
    const [rows, total] = await query
      .orderBy('comment.created_at', options.sort === 'newest' ? 'DESC' : 'ASC')
      .addOrderBy('comment.id', 'ASC')
      .skip(options.offset)
      .take(options.limit)
      .getManyAndCount();
    return { rows, total };
  }

  /** A page of one comment's direct replies, oldest first. */
  async replies(
    parentId: string,
    options: {
      readonly limit: number;
      readonly offset: number;
      readonly hiddenAuthors: readonly string[];
    },
  ): Promise<ProductCommentRows> {
    const query = this.manager()
      .getRepository(ProductCommentRow)
      .createQueryBuilder('comment')
      .where('comment.parent_id = :parentId', { parentId });
    if (options.hiddenAuthors.length > 0) {
      query.andWhere('(comment.author_id IS NULL OR comment.author_id NOT IN (:...hidden))', {
        hidden: options.hiddenAuthors,
      });
    }
    const [rows, total] = await query
      .orderBy('comment.created_at', 'ASC')
      .addOrderBy('comment.id', 'ASC')
      .skip(options.offset)
      .take(options.limit)
      .getManyAndCount();
    return { rows, total };
  }

  /** `reply_count` = the parent's published direct replies. */
  async recountReplies(commentId: string, manager: EntityManager): Promise<void> {
    await manager.query(
      `UPDATE product_comments
          SET reply_count = (
            SELECT count(*)::int FROM product_comments child
             WHERE child.parent_id = $1 AND child.status = 'published'
          )
        WHERE id = $1`,
      [commentId],
    );
  }

  /* ------------------------------------------------------------------- likes */

  /** @returns whether a like was added (false when it already existed). */
  async like(commentId: string, userId: string, manager: EntityManager): Promise<boolean> {
    const result = await manager
      .getRepository(ProductCommentLikeRow)
      .createQueryBuilder()
      .insert()
      .into(ProductCommentLikeRow)
      .values({ commentId, userId })
      .orIgnore()
      .execute();
    return (result.raw as unknown[]).length > 0;
  }

  async unlike(commentId: string, userId: string, manager: EntityManager): Promise<void> {
    await manager.getRepository(ProductCommentLikeRow).delete({ commentId, userId });
  }

  /**
   * `like_count` recomputed, and returned. The `UPDATE … RETURNING` is wrapped
   * in a CTE so TypeORM hands back rows rather than `[rows, count]`.
   */
  async recountLikes(commentId: string, manager: EntityManager): Promise<number> {
    const rows: { like_count: number }[] = await manager.query(
      `WITH updated AS (
         UPDATE product_comments
            SET like_count = (SELECT count(*)::int FROM product_comment_likes WHERE comment_id = $1)
          WHERE id = $1
          RETURNING like_count
       )
       SELECT like_count FROM updated`,
      [commentId],
    );
    return rows[0]?.like_count ?? 0;
  }

  /** Of these comments, the ones this person liked. */
  async likedAmong(userId: string, commentIds: readonly string[]): Promise<Set<string>> {
    if (commentIds.length === 0) return new Set();
    const rows = await this.manager()
      .getRepository(ProductCommentLikeRow)
      .find({ where: { userId, commentId: In([...commentIds]) } });
    return new Set(rows.map((row) => row.commentId));
  }

  /* ------------------------------------------------------------ data rights */

  async authoredBy(userId: string): Promise<ProductCommentRow[]> {
    return this.manager()
      .getRepository(ProductCommentRow)
      .find({ where: { authorId: userId }, order: { createdAt: 'ASC' } });
  }

  async likesBy(userId: string, manager?: EntityManager): Promise<ProductCommentLikeRow[]> {
    return this.manager(manager).getRepository(ProductCommentLikeRow).find({ where: { userId } });
  }

  /**
   * `AUTH-6`: the person's words go, the thread's shape stays. Published
   * comments become `deleted` tombstones; removed ones keep their status and
   * reason (a moderator's record) but lose their author. Returns the rows
   * changed and the parents whose reply counts moved.
   */
  async anonymiseAuthor(
    userId: string,
    manager: EntityManager,
  ): Promise<{ readonly changed: number; readonly parents: string[] }> {
    const affected = await manager.getRepository(ProductCommentRow).find({
      select: { id: true, parentId: true },
      where: { authorId: userId },
    });
    await manager.query(
      `UPDATE product_comments
          SET author_id = NULL,
              body = NULL,
              status = CASE WHEN status = 'published' THEN 'deleted' ELSE status END
        WHERE author_id = $1`,
      [userId],
    );
    const parents = [
      ...new Set(affected.map((row) => row.parentId).filter((id): id is string => id !== null)),
    ];
    return { changed: affected.length, parents };
  }

  async deleteLikesBy(userId: string, manager: EntityManager): Promise<string[]> {
    const likes = await this.likesBy(userId, manager);
    await manager.getRepository(ProductCommentLikeRow).delete({ userId });
    return likes.map((like) => like.commentId);
  }

  /** Removals a person made as the product's owner, kept without their id. */
  async forgetRemover(userId: string, manager: EntityManager): Promise<number> {
    const result = await manager
      .getRepository(ProductCommentRow)
      .update({ removedBy: userId, removalReason: Not(IsNull()) }, { removedBy: null });
    return result.affected ?? 0;
  }
}
