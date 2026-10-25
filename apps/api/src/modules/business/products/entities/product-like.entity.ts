/**
 * `product_likes` — one row per person per product, and the row is the like
 * (TASK-181 · q1292). See the migration's header.
 */

import { CreateDateColumn, Entity, PrimaryColumn } from 'typeorm';

@Entity({ name: 'product_likes' })
export class ProductLikeRow {
  @PrimaryColumn({ name: 'product_id', type: 'uuid' })
  productId!: string;

  @PrimaryColumn({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
