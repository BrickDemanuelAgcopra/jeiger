/**
 * `business_reports` — `BIZ-7`'s "suggested edits, duplicate/fraud reports"
 * (feature map §8, row 3).
 *
 * Separate from `business_submissions` because it is a different kind of thing
 * with a different ending. A submission is made *by* somebody with a stake in
 * the listing and ends in an edit; a report is made *about* a listing by
 * anybody and ends — for `duplicate` and `fraud` — in a Trust & Safety case.
 * Folding them together would put a stranger's fraud allegation in the same
 * queue as an owner's name change.
 *
 * **Which queue is derived, not stored.** `reportQueueOf(kind)` sends a
 * suggested edit to §8's "edit-review queue" and the other two to its
 * "investigation queue". Storing the queue would let a submitter pick the
 * shorter one.
 *
 * **`case_id` carries no foreign key.** `cases` is P25's table and does not
 * exist yet; the column is written when P25 opens a case from a report, and a
 * constraint against a table that is not there would be a migration that cannot
 * run. The same reasoning `service_areas.owner_id` and `user_roles.scope_id`
 * already record.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { BusinessReportKind, BusinessReportStatus } from '@jeiger/contracts';

@Entity({ name: 'business_reports' })
/** The two §8 queues: one status, one kind, oldest first. */
@Index('business_reports_status_created_idx', ['status', 'kind', 'createdAt'])
/** "What has been reported about this listing". */
@Index('business_reports_business_idx', ['businessId'])
/** The erasure sweep, and the per-user anti-spam check. */
@Index('business_reports_reporter_idx', ['reporterUserId'])
export class BusinessReportRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'business_id', type: 'uuid' })
  businessId!: string;

  @Column({ type: 'text' })
  kind!: BusinessReportKind;

  /** Null once the reporter's account is erased; the decision record survives. */
  @Column({ name: 'reporter_user_id', type: 'uuid', nullable: true })
  reporterUserId!: string | null;

  @Column({ type: 'text', default: 'open' })
  status!: BusinessReportStatus;

  /** One of `BusinessReportPayloadSchema`'s three shapes, keyed by `kind`. */
  @Column({ name: 'payload_json', type: 'jsonb' })
  payload!: unknown;

  @Column({ type: 'text', nullable: true })
  resolution!: string | null;

  /** The P25 case opened from this report. No foreign key — see the header. */
  @Column({ name: 'case_id', type: 'uuid', nullable: true })
  caseId!: string | null;

  @Column({ name: 'decided_by', type: 'uuid', nullable: true })
  decidedBy!: string | null;

  @Column({ name: 'decided_at', type: 'timestamptz', nullable: true })
  decidedAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
