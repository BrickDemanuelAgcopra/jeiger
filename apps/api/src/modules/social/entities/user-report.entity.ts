/**
 * `user_reports` — `SOC-1`, feature map §19 ("Block / report users").
 *
 * The reporting *affordance* and the evidence it produces. It is deliberately
 * not a moderation case: `TS-1` (P25) owns cases, queues, enforcement and
 * appeals, and this module having an opinion about what happens next would put
 * moderation policy in the social graph. `state` moves to `actioned` or
 * `dismissed` when P25 resolves it, and until then every report sits at `open`.
 *
 * The same split P22 made for `collection_reports`.
 */

import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';
import type { UserReportReason, UserReportState } from '@jeiger/contracts';

@Entity({ name: 'user_reports' })
/** P25's queue: open reports about one account, newest first. */
@Index('user_reports_queue_idx', ['reportedUserId', 'createdAt'])
export class UserReportRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'reporter_id', type: 'uuid' })
  reporterId!: string;

  @Column({ name: 'reported_user_id', type: 'uuid' })
  reportedUserId!: string;

  /** The conversation the reporter was looking at, when there was one. */
  @Column({ name: 'conversation_id', type: 'uuid', nullable: true })
  conversationId!: string | null;

  @Column({ type: 'text' })
  reason!: UserReportReason;

  @Column({ type: 'text', nullable: true })
  note!: string | null;

  @Column({ type: 'text', default: 'open' })
  state!: UserReportState;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @Column({ name: 'resolved_at', type: 'timestamptz', nullable: true })
  resolvedAt!: Date | null;
}
