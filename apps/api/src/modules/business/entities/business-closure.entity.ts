/**
 * `business_closures` — feature map §7's "temporary/permanent closure;
 * reopening", with the workflow the same row gives it: "Manage; **request**
 * closure/reopen" in the Business column and "**approve** closure/reopen" in
 * the Super Admin one.
 *
 * A closure is therefore a *request* with a decision on it, not a flag on the
 * listing — which is why it is a table rather than two columns on `businesses`.
 * Only rows at `approved` reach the hours engine; a `requested` row changes
 * nothing about whether the business is open, which is what makes the approval
 * step mean something.
 *
 * **`reopened` is a status rather than a deletion.** A business that closed for
 * three weeks and reopened has a history, and §7's "reopening" is an event
 * somebody approved. Deleting the row would lose both, and a support agent
 * asking "why did this listing say closed in March" would have nothing to read.
 *
 * Two CHECKs the application is not trusted with: a permanent closure has no
 * end date, and an end date is not before its start.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { ClosureKind, ClosureRequestStatus } from '@jeiger/contracts';

@Entity({ name: 'business_closures' })
/** The hours engine's read: this listing's approved closures. */
@Index('business_closures_business_status_idx', ['businessId', 'status'])
/** The §7 approval queue: oldest request first. */
@Index('business_closures_status_created_idx', ['status', 'createdAt'])
export class BusinessClosureRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'business_id', type: 'uuid' })
  businessId!: string;

  @Column({ type: 'text' })
  kind!: ClosureKind;

  /** `YYYY-MM-DD` in the business's own zone. */
  @Column({ name: 'starts_on', type: 'date' })
  startsOn!: string;

  /** Inclusive, and null exactly when the closure is permanent. */
  @Column({ name: 'ends_on', type: 'date', nullable: true })
  endsOn!: string | null;

  @Column({ type: 'text', nullable: true })
  reason!: string | null;

  @Column({ type: 'text', default: 'requested' })
  status!: ClosureRequestStatus;

  @Column({ name: 'requested_by', type: 'uuid', nullable: true })
  requestedBy!: string | null;

  @Column({ name: 'decided_by', type: 'uuid', nullable: true })
  decidedBy!: string | null;

  /**
   * Feature map §7's "request … reopen", the business half.
   *
   * Beside `status` rather than in it: the hours engine reads `approved` as
   * "this listing is shut right now", so a closure whose reopening has merely
   * been *asked for* has to stay `approved` or filling in a form would reopen
   * the shop with no approval in it. `AddClosureReopenRequests1789002200000`
   * carries the full argument, and the CHECK that only an approved closure may
   * hold one.
   */
  @Column({ name: 'reopen_requested_at', type: 'timestamptz', nullable: true })
  reopenRequestedAt!: Date | null;

  @Column({ name: 'reopen_requested_by', type: 'uuid', nullable: true })
  reopenRequestedBy!: string | null;

  @Column({ name: 'decided_at', type: 'timestamptz', nullable: true })
  decidedAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
