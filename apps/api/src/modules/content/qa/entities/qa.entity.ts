/**
 * P83a's business Q&A rows (`QA-1`; ADR-091). The invariants the database
 * holds — a tombstone without text, a removal with a reason, one vote and one
 * follow per person, counts that never go negative — are listed in
 * `1789006400000-CreateBusinessQa`.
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

/** `business_questions` — one question asked about one listing. */
@Entity({ name: 'business_questions' })
export class BusinessQuestionRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'business_id', type: 'uuid' })
  businessId!: string;

  /** Null once the author's account is erased; the thread stands without them. */
  @Column({ name: 'author_id', type: 'uuid', nullable: true })
  authorId!: string | null;

  /** Null on a tombstone, and only on a tombstone. */
  @Column({ type: 'text', nullable: true })
  body!: string | null;

  @Column({ type: 'text', default: 'published' })
  status!: CommunityPostStatus;

  /** Published answers, recomputed in the transaction of every write that moves it. */
  @Column({ name: 'answer_count', type: 'int', default: 0 })
  answerCount!: number;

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

/** `business_answers` — one answer to one question. */
@Entity({ name: 'business_answers' })
export class BusinessAnswerRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'question_id', type: 'uuid' })
  questionId!: string;

  /**
   * Denormalised from the question, so the moderation console can page a
   * listing's answers and an author's role can be resolved without reading the
   * question first.
   */
  @Column({ name: 'business_id', type: 'uuid' })
  businessId!: string;

  @Column({ name: 'author_id', type: 'uuid', nullable: true })
  authorId!: string | null;

  @Column({ type: 'text', nullable: true })
  body!: string | null;

  @Column({ type: 'text', default: 'published' })
  status!: CommunityPostStatus;

  /** Maintained from `business_answer_votes`, so it can always be recomputed. */
  @Column({ name: 'helpful_count', type: 'int', default: 0 })
  helpfulCount!: number;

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

/** `business_answer_votes` — one helpful vote per person per answer. */
@Entity({ name: 'business_answer_votes' })
export class BusinessAnswerVoteRow {
  @PrimaryColumn({ name: 'answer_id', type: 'uuid' })
  answerId!: string;

  @PrimaryColumn({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

/** `business_question_follows` — one follow per person per question. */
@Entity({ name: 'business_question_follows' })
export class BusinessQuestionFollowRow {
  @PrimaryColumn({ name: 'question_id', type: 'uuid' })
  questionId!: string;

  @PrimaryColumn({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
