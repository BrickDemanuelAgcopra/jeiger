/**
 * The three tables that hang off one review — `REV-1`, feature map §16.
 *
 * Together in one file because they are always read together: rendering a
 * review means its replies, whether the viewer already found it helpful, and
 * the tags it carries. All three cascade from `reviews`, because a reply to a
 * review that no longer exists is unreadable and a vote on one counts nothing.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryColumn,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { ReplyVisibility, ReviewFeedbackKind } from '@jeiger/contracts';

/**
 * `review_replies` — feature map §16's "Public reply / private reply / edit /
 * delete reply".
 *
 * A `private` reply is readable by its author, the review's author and a
 * moderator working the queue, and by nobody else. It is **not** a DM:
 * `SOC-1`'s conversations are P24's, and threading an owner's reply into an
 * inbox that does not exist yet would be inventing a requirement.
 *
 * `visibility` is fixed at creation and cannot be edited, which is why
 * `ReviewReplyUpdateSchema` carries only a body: a private note the owner could
 * later publish would be a promise broken after the fact.
 */
@Entity({ name: 'review_replies' })
@Index('review_replies_review_idx', ['reviewId', 'createdAt'])
export class ReviewReplyRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'review_id', type: 'uuid' })
  reviewId!: string;

  /** The entity's owner, as `ContentSubjectRegistry` answered at the time. */
  @Column({ name: 'author_id', type: 'uuid' })
  authorId!: string;

  @Column({ type: 'text' })
  visibility!: ReplyVisibility;

  @Column({ type: 'text' })
  body!: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;

  @Column({ name: 'edited_at', type: 'timestamptz', nullable: true })
  editedAt!: Date | null;
}

/**
 * `review_votes` — feature map §16's "useful/helpful votes".
 *
 * A row per person per review, which is what makes `reviews.helpful_count`
 * recomputable rather than a number that can only ever drift. Whether a vote
 * may be taken back is `review.helpful_vote_withdrawable`, not a schema rule —
 * the row is deleted when it is.
 */
@Entity({ name: 'review_votes' })
/** The erasure sweep, and "which of these have I already voted on". */
@Index('review_votes_user_idx', ['userId'])
export class ReviewVoteRow {
  @PrimaryColumn({ name: 'review_id', type: 'uuid' })
  reviewId!: string;

  @PrimaryColumn({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

/**
 * `review_feedback` — the "what people liked / went wrong" tags.
 *
 * A table rather than a `text[]` column on `reviews`, because feature map §16
 * asks for **review analytics** over these: "how many people said the music was
 * too loud" is a `GROUP BY` here and a GIN-indexed array unnest there, and the
 * filter (`?feedbackKey=`) is an index scan rather than a containment test.
 *
 * `key` is a `catalog_items` key in `review_liked` or `review_went_wrong` and
 * is not a foreign key: both catalogues ship empty, so a constraint would
 * refuse every tag until an administrator wrote the vocabulary.
 */
@Entity({ name: 'review_feedback' })
/** The analytics `GROUP BY`, and the `feedbackKey` filter. */
@Index('review_feedback_key_idx', ['kind', 'key'])
export class ReviewFeedbackRow {
  @PrimaryColumn({ name: 'review_id', type: 'uuid' })
  reviewId!: string;

  @PrimaryColumn({ type: 'text' })
  kind!: ReviewFeedbackKind;

  @PrimaryColumn({ type: 'text' })
  key!: string;
}
