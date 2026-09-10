/**
 * `cases` — PDD §5.2's row, the unified moderation case (`TS-1`).
 *
 * The column names are PDD's, including the two that read oddly in TypeScript
 * (`evidence_json`, `actions_json`): the design document writes them that way,
 * a migration a reviewer can compare against §5.2 line by line is worth more
 * than a tidier column, and the property names here carry the pleasant
 * spelling anyway.
 *
 * **The three JSONB columns are appended to and never rewritten.** A moderator
 * adds an action, a note or a piece of evidence; nothing edits or removes one.
 * The store enforces that by only ever issuing `jsonb || …`, and the
 * *guarantee* — the thing a bug cannot get around — is that every action also
 * wrote an `admin_audit` row inside the same transaction, and that table has
 * triggers against UPDATE, DELETE and TRUNCATE.
 *
 * They are columns rather than tables because PDD §5.2 says so and because
 * nothing queries into them: a case is read whole, by one moderator, in one
 * console. The two facts that *are* queried — which desk owns it, how many
 * people reported it — are real columns.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type {
  AppealStatus,
  CaseActionRecord,
  CaseEntityType,
  CaseEvidence,
  CaseNote,
  CasePriority,
  CaseQueue,
  CaseStatus,
} from '@jeiger/contracts';

@Entity({ name: 'cases' })
/** The queue read, and §38's moderation history for one entity. */
@Index('cases_entity_history_idx', ['entityType', 'entityId', 'createdAt'])
export class CaseRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'entity_type', type: 'text' })
  entityType!: CaseEntityType;

  @Column({ name: 'entity_id', type: 'uuid' })
  entityId!: string;

  /**
   * The **first** reporter, as PDD §5.2 writes it.
   *
   * Nullable, because a case can be opened by a policy scan or by a moderator
   * who saw something rather than by a person reporting it. Every reporter —
   * the first one included — is also a `reports` row.
   */
  @Column({ name: 'reporter_id', type: 'uuid', nullable: true })
  reporterId!: string | null;

  /**
   * A `report_reasons` catalogue key. Not a foreign key, for the reason
   * `media_reports.reason` records: a constraint against a catalogue that ships
   * empty would refuse every report.
   */
  @Column({ name: 'reason_id', type: 'text', nullable: true })
  reasonId!: string | null;

  @Column({ type: 'text', default: 'normal' })
  priority!: CasePriority;

  @Column({ name: 'assignee_id', type: 'uuid', nullable: true })
  assigneeId!: string | null;

  @Column({ type: 'text', default: 'open' })
  status!: CaseStatus;

  /** Which of feature map §38's moderation desks owns it. */
  @Column({ type: 'text' })
  queue!: CaseQueue;

  /** Tiered review (§31). Starts at 1; `trust.case_max_tier` is the ceiling. */
  @Column({ type: 'int', default: 1 })
  tier!: number;

  /** How many people reported it — what `trust.routing_rules[].minReports` reads. */
  @Column({ name: 'report_count', type: 'int', default: 0 })
  reportCount!: number;

  @Column({ name: 'evidence_json', type: 'jsonb', default: () => `'[]'::jsonb` })
  evidenceJson!: CaseEvidence[];

  @Column({ name: 'actions_json', type: 'jsonb', default: () => `'[]'::jsonb` })
  actionsJson!: CaseActionRecord[];

  /** A moderator's own words. Never shown to a reporter or to the subject. */
  @Column({ type: 'jsonb', default: () => `'[]'::jsonb` })
  notes!: CaseNote[];

  @Column({ name: 'appeal_status', type: 'text', default: 'none' })
  appealStatus!: AppealStatus;

  @Column({ name: 'appeal_reason', type: 'text', nullable: true })
  appealReason!: string | null;

  /** Withdrawn attempts included — see `trust.appeal_max_per_case`. */
  @Column({ name: 'appeal_count', type: 'int', default: 0 })
  appealCount!: number;

  @Column({ name: 'appealed_at', type: 'timestamptz', nullable: true })
  appealedAt!: Date | null;

  /** Non-null exactly when the case is closed — a database `CHECK`, not a habit. */
  @Column({ name: 'resolved_at', type: 'timestamptz', nullable: true })
  resolvedAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
