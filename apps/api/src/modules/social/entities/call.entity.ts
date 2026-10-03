/**
 * TASK-104a's call rows (`SOC-3`; ADR-155). The invariants the database holds —
 * an ended call with its reason and time, an answered one with its cap, a
 * duration only once both exist — are listed in `1789010480000-CreateCalls`.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryColumn,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { CallEndReason, CallMedia, CallStatus, RtcProvider } from '@jeiger/contracts';

/** `calls` — one ring between the two people of a conversation, and what became of it. */
@Entity({ name: 'calls' })
export class CallRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'conversation_id', type: 'uuid' })
  conversationId!: string;

  /** Null once the caller's account is erased. */
  @Column({ name: 'caller_id', type: 'uuid', nullable: true })
  callerId!: string | null;

  /** Null once the callee's account is erased. */
  @Column({ name: 'callee_id', type: 'uuid', nullable: true })
  calleeId!: string | null;

  @Column({ type: 'text' })
  media!: CallMedia;

  @Column({ type: 'text' })
  status!: CallStatus;

  @Column({ name: 'end_reason', type: 'text', nullable: true })
  endReason!: CallEndReason | null;

  /** Who issued the relay credentials when the call was placed. */
  @Column({ type: 'text' })
  provider!: RtcProvider;

  /** The edge's country for the caller at start — the figures' only geography. */
  @Column({ name: 'caller_country', type: 'char', length: 2, nullable: true })
  callerCountry!: string | null;

  @Column({ name: 'ring_expires_at', type: 'timestamptz' })
  ringExpiresAt!: Date;

  @Column({ name: 'answered_at', type: 'timestamptz', nullable: true })
  answeredAt!: Date | null;

  /** `answered_at + calls.limits.maxDurationMinutes`, fixed at the answer. */
  @Column({ name: 'ends_by', type: 'timestamptz', nullable: true })
  endsBy!: Date | null;

  @Column({ name: 'ended_at', type: 'timestamptz', nullable: true })
  endedAt!: Date | null;

  @Column({ name: 'duration_seconds', type: 'int', nullable: true })
  durationSeconds!: number | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

/** `call_quality_reports` — one party's own measurement of one call. */
@Entity({ name: 'call_quality_reports' })
export class CallQualityReportRow {
  @PrimaryColumn({ name: 'call_id', type: 'uuid' })
  callId!: string;

  @PrimaryColumn({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Column({ name: 'rtt_ms', type: 'int', nullable: true })
  rttMs!: number | null;

  @Column({ name: 'jitter_ms', type: 'int', nullable: true })
  jitterMs!: number | null;

  /** `numeric(5,2)`, which the driver answers as a string; the store converts. */
  @Column({ name: 'packet_loss_pct', type: 'numeric', precision: 5, scale: 2, nullable: true })
  packetLossPct!: string | null;

  @Column({ name: 'bitrate_kbps', type: 'int', nullable: true })
  bitrateKbps!: number | null;

  @Column({ name: 'setup_ms', type: 'int', nullable: true })
  setupMs!: number | null;

  @Column({ type: 'boolean', nullable: true })
  relayed!: boolean | null;

  @Column({ name: 'reported_at', type: 'timestamptz' })
  reportedAt!: Date;
}
