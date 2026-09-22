/**
 * `trust_detections`, `detection_models` and `detection_feedback` — what an
 * automated detector found, which model found it, and whether a person agreed
 * (`TS-3`, P85b · TASK-085b; ADR-100).
 *
 * The three are one file because they are one subject and because nothing
 * outside `modules/trust` may touch any of them: a detection is a case waiting
 * to be opened, and a case is this module's.
 *
 * `score` and `threshold` are `numeric(4,3)` in the database and **`string`
 * here**, which is not an oversight. `pg` hands back `numeric` as a string so
 * that an exact decimal is not silently rounded through a float, and the store
 * is what converts — the same arrangement every money column in this repository
 * uses. Reading `Number(row.score)` in one place beats discovering somewhere
 * that `0.85 !== 0.85`.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { CaseEntityType, DetectionFeedbackSource, DetectionVerdict } from '@jeiger/contracts';
import type { TrustDetector } from '@jeiger/contracts';

/**
 * A versioned parameter set for a detector that is arithmetic rather than a
 * prompt — feature map §31 row 4's "model versioning".
 *
 * `ai_prompts`' two indexes, for `ai_prompts`' reasons: `(key, version)` unique
 * so a version is never rewritten, and one active row per key enforced by a
 * partial unique index rather than by a service remembering to be careful.
 */
@Entity({ name: 'detection_models' })
@Index('detection_models_key_history_idx', ['key', 'version'])
export class DetectionModelRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  /** `deception` today. Lower_snake_case, enforced by a CHECK. */
  @Column({ type: 'text' })
  key!: string;

  @Column({ type: 'int' })
  version!: number;

  /** Parsed with the key's own schema; never cast. */
  @Column({ name: 'params_json', type: 'jsonb' })
  paramsJson!: unknown;

  @Column({ type: 'text', nullable: true })
  notes!: string | null;

  /** At most one per key, by `detection_models_one_active_per_key`. */
  @Column({ type: 'boolean', default: false })
  active!: boolean;

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

/**
 * One finding, per detector per subject per UTC day.
 *
 * `caseId === null` means **recorded and not filed**: either the filing failed,
 * or the score reached only the flag threshold and no case was ever meant to be
 * opened. The console tells the two apart by whether `threshold` came from
 * `trust.detector_thresholds`, which is why the number is stored beside the
 * score rather than looked up live — a threshold an operator moved afterwards
 * must not rewrite what was decided at the time.
 */
@Entity({ name: 'trust_detections' })
@Index('trust_detections_entity_idx', ['entityType', 'entityId'])
export class TrustDetectionRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'text' })
  detector!: TrustDetector;

  @Column({ name: 'entity_type', type: 'text' })
  entityType!: CaseEntityType;

  @Column({ name: 'entity_id', type: 'uuid' })
  entityId!: string;

  /** `YYYY-MM-DD`, UTC. Half of the per-day uniqueness. */
  @Column({ name: 'found_on', type: 'date' })
  foundOn!: string;

  @Column({ type: 'numeric', precision: 4, scale: 3 })
  score!: string;

  @Column({ type: 'numeric', precision: 4, scale: 3 })
  threshold!: string;

  /** Facts and numbers, never a verdict, and never the text that was scored. */
  @Column({ type: 'text' })
  detail!: string;

  /** Where the scan ran — `review`, `profile`, `group`. Logged, not branched on. */
  @Column({ type: 'text', nullable: true })
  surface!: string | null;

  /** `deception` for a `detection_models` row, the prompt key for a model's. */
  @Column({ name: 'model_key', type: 'text', nullable: true })
  modelKey!: string | null;

  /** `null`: no version was written and the catalogued default was used. */
  @Column({ name: 'model_version', type: 'int', nullable: true })
  modelVersion!: number | null;

  @Column({ name: 'case_id', type: 'uuid', nullable: true })
  caseId!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

/** Whether a person agreed — §31 row 4's "feedback dashboards". */
@Entity({ name: 'detection_feedback' })
export class DetectionFeedbackRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'detection_id', type: 'uuid' })
  detectionId!: string;

  @Column({ type: 'text' })
  verdict!: DetectionVerdict;

  @Column({ type: 'text' })
  source!: DetectionFeedbackSource;

  /** `null` for a verdict derived from a case decision by a job rather than a person. */
  @Column({ name: 'actor_id', type: 'uuid', nullable: true })
  actorId!: string | null;

  @Column({ type: 'text', nullable: true })
  note!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

export const TRUST_DETECTION_ENTITIES = [
  DetectionModelRow,
  TrustDetectionRow,
  DetectionFeedbackRow,
] as const;
