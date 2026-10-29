/**
 * Every statement that touches `product_likes` (TASK-181 · q1292).
 *
 * The row is the like, so the two writes answer whether they **changed**
 * anything: `ProductActionService` spends the daily like ceiling and writes a
 * log row only for a change, which is what makes `PUT` and `DELETE` idempotent
 * in their side effects and not only in their end state.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, In, type EntityManager } from 'typeorm';

import { ProductLikeRow } from './entities/product-like.entity.js';

@Injectable()
export class ProductLikeStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  private manager(manager?: EntityManager): EntityManager {
    return manager ?? this.dataSource.manager;
  }

  transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(work);
  }

  /** @returns whether a like was added (false when this person already liked it). */
  async like(productId: string, userId: string, manager: EntityManager): Promise<boolean> {
    const result = await manager
      .getRepository(ProductLikeRow)
      .createQueryBuilder()
      .insert()
      .into(ProductLikeRow)
      .values({ productId, userId })
      .orIgnore()
      .execute();
    return (result.raw as unknown[]).length > 0;
  }

  /** @returns whether a like was removed (false when there was none). */
  async unlike(productId: string, userId: string, manager: EntityManager): Promise<boolean> {
    const result = await manager.getRepository(ProductLikeRow).delete({ productId, userId });
    return (result.affected ?? 0) > 0;
  }

  /** How many people like this product. */
  async count(productId: string, manager?: EntityManager): Promise<number> {
    return this.manager(manager).getRepository(ProductLikeRow).countBy({ productId });
  }

  /** Of these products, the ones this person likes. */
  async likedAmong(userId: string, productIds: readonly string[]): Promise<Set<string>> {
    if (productIds.length === 0) return new Set();
    const rows = await this.manager()
      .getRepository(ProductLikeRow)
      .find({ where: { userId, productId: In([...productIds]) } });
    return new Set(rows.map((row) => row.productId));
  }

  /* ------------------------------------------------------------ data rights */

  async likesBy(userId: string): Promise<ProductLikeRow[]> {
    return this.manager()
      .getRepository(ProductLikeRow)
      .find({ where: { userId }, order: { createdAt: 'ASC' } });
  }

  /** `AUTH-6`: every like this person gave. @returns how many rows went. */
  async deleteLikesBy(userId: string): Promise<number> {
    const result = await this.manager().getRepository(ProductLikeRow).delete({ userId });
    return result.affected ?? 0;
  }
}
