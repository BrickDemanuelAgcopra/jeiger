/**
 * Product comment rows (TASK-132 · `HOME-9`). The invariants the database
 * holds — tombstones without text, a well-formed thread, one like per person —
 * are the event comment's, listed in `1789012200000-CreateProductComments`.
 *
 * `product_id` names a row `modules/business` owns and carries no foreign key
 * to it, as `reviews.entity_id` does not: this module never reads `products`,
 * and asks `ContentSubjectRegistry` whether one is visible.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryColumn,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { CommunityPostStatus } from '@jeiger/contracts';

/** `product_comments` — a comment under a product, or a reply to one. */
@Entity({ name: 'product_comments' })
export class ProductCommentRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'product_id', type: 'uuid' })
  productId!: string;

  @Column({ name: 'parent_id', type: 'uuid', nullable: true })
  parentId!: string | null;

  /** The top-level comment this reply belongs to; null on a top-level comment. */
  @Column({ name: 'root_id', type: 'uuid', nullable: true })
  rootId!: string | null;

  @Column({ type: 'int', default: 0 })
  depth!: number;

  /** Direct replies that are not tombstones, recomputed on every write that moves it. */
  @Column({ name: 'reply_count', type: 'int', default: 0 })
  replyCount!: number;

  /** Null once the author's account is erased. */
  @Column({ name: 'author_id', type: 'uuid', nullable: true })
  authorId!: string | null;

  /** Whether the author could act as the product's owner when they wrote it. */
  @Column({ name: 'by_owner', type: 'boolean', default: false })
  byOwner!: boolean;

  /** Null on a tombstone, and only on a tombstone. */
  @Column({ type: 'text', nullable: true })
  body!: string | null;

  @Column({ type: 'text', default: 'published' })
  status!: CommunityPostStatus;

  @Column({ name: 'like_count', type: 'int', default: 0 })
  likeCount!: number;

  @Column({ name: 'edited_at', type: 'timestamptz', nullable: true })
  editedAt!: Date | null;

  @Column({ name: 'removed_by', type: 'uuid', nullable: true })
  removedBy!: string | null;

  @Column({ name: 'removal_reason', type: 'text', nullable: true })
  removalReason!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

/** `product_comment_likes` — one per person per comment. */
@Entity({ name: 'product_comment_likes' })
export class ProductCommentLikeRow {
  @PrimaryColumn({ name: 'comment_id', type: 'uuid' })
  commentId!: string;

  @PrimaryColumn({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
