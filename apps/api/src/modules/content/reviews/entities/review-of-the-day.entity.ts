/**
 * `review_of_the_day` — `REV-2`'s third clause (P85c · TASK-085c; ADR-101).
 *
 * > "Recommended vs non-recommended reviews, fake-review detection, **Review of
 * > the Day**"
 *
 * One row per UTC day. The row stores the **key, not the content**: a pick is a
 * review id, so an edited review is what the next reader sees and a removed one
 * takes its day with it (`ON DELETE CASCADE`). That is the `date_shares` rule
 * (P69) — there is no copy to go stale and no sync job to lag.
 *
 * `pickedFor` is the primary key and `reviewId` is UNIQUE, which is "never the
 * same review twice" as a database rule rather than as something the selection
 * has to remember between runs.
 *
 * `score` is nullable and **null is the shipped state**: every weight in
 * `review.review_of_the_day.weights` is zero, so the pick is a seeded draw and
 * there is no ranking to report. A console reading a null score may say the
 * review was chosen; it may not say it was the best.
 */

import { Column, Entity, PrimaryColumn } from 'typeorm';

@Entity({ name: 'review_of_the_day' })
export class ReviewOfTheDayRow {
  /** The UTC day, as a `date`. TypeORM reads a `date` column as `YYYY-MM-DD`. */
  @PrimaryColumn({ name: 'picked_for', type: 'date' })
  pickedFor!: string;

  @Column({ name: 'review_id', type: 'uuid' })
  reviewId!: string;

  /** `numeric` reaches TypeORM as a string; the store parses it. */
  @Column({ type: 'numeric', precision: 6, scale: 3, nullable: true })
  score!: string | null;

  @Column({ name: 'picked_at', type: 'timestamptz', default: () => 'now()' })
  pickedAt!: Date;
}
