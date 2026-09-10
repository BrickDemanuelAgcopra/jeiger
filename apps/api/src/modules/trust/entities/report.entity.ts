/**
 * `reports` — the intake row, one per reporter per entity (`TS-1`).
 *
 * A case is the queue item; this is the *person*. The split matters in three
 * places and none of them is cosmetic:
 *
 *  - **Fifty reports of one photo are one queue item.** `cases` holds the
 *    photo; these hold the fifty.
 *  - **A reporter has their own view of their own report.** `state` moves when
 *    the case is decided, and it is what `GET /reports/mine` shows. The case id
 *    is never disclosed to them: learning it would tell them how many other
 *    people complained, which is somebody else's business.
 *  - **Erasure removes what a person said and keeps the case.** The report
 *    carries `reporter_id`, so it goes; the case is the evidence a decision
 *    rested on and stays. That is the position `SocialDataRightsContributor`
 *    took towards `user_reports` and it is the same trade.
 *
 * `UNIQUE (reporter_id, entity_type, entity_id)` — reporting the same thing
 * twice updates this row. Not because repeating is naughty, but because
 * `report_count` has to measure *agreement* rather than persistence: without
 * the constraint, one determined person could satisfy a
 * `trust.routing_rules[].minReports` threshold on their own.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { CaseEntityType, ReportState } from '@jeiger/contracts';

@Entity({ name: 'reports' })
/** The case detail view: who reported this, in order. */
@Index('reports_case_idx', ['caseId', 'createdAt'])
export class ReportRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  /** `ON DELETE CASCADE` — a report with no case is a row nothing can answer for. */
  @Column({ name: 'case_id', type: 'uuid' })
  caseId!: string;

  @Column({ name: 'reporter_id', type: 'uuid' })
  reporterId!: string;

  /**
   * Denormalised from the case on purpose.
   *
   * `trust.report_rate_per_day` and the erasure export both read a person's
   * reports without touching `cases`, and the pair is immutable once written —
   * a report cannot be moved to another entity — so there is nothing here that
   * can drift out of step with the case it points at.
   */
  @Column({ name: 'entity_type', type: 'text' })
  entityType!: CaseEntityType;

  @Column({ name: 'entity_id', type: 'uuid' })
  entityId!: string;

  /** A `report_reasons` catalogue key. */
  @Column({ type: 'text' })
  reason!: string;

  /** Capped by the DTO, never rendered as HTML. A report is not a payload. */
  @Column({ type: 'text', nullable: true })
  note!: string | null;

  @Column({ type: 'text', default: 'open' })
  state!: ReportState;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  /** Bumped when the same person reports the same thing again. */
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
