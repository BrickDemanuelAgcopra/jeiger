/**
 * `trust_detections`, `detection_models` and `detection_feedback` — the only
 * code that reads or writes the three (`TS-3`, P85b · TASK-085b).
 *
 * Four things it does that a bare repository call would not:
 *
 * **1. `record` is insert-or-nothing, and the caller learns which.** The
 * per-day UNIQUE is what makes a finding once a day; `ON CONFLICT DO NOTHING
 * RETURNING id` answers `null` for the second one, and only an inserted row is
 * ever filed. `RpsStandingsStore.recordCheat` is the same shape for the same
 * reason.
 *
 * **2. `attachCase` guards on `case_id IS NULL`.** A redelivered filing must
 * not overwrite the case a previous one opened, which is `attachCase`'s
 * `IsNull()` guard in P64 said as SQL.
 *
 * **3. `recordFeedback` lets a person overrule a derivation and never the
 * reverse.** One row per detection, upserted, and the `WHERE` clause on the
 * `DO UPDATE` is what encodes "a moderator's explicit mark replaces a verdict
 * derived from a case decision; a case decision never replaces a moderator's".
 * Doing it in the statement rather than in a read-then-write means two
 * moderators deciding at once cannot lose one of the answers.
 *
 * **4. `numeric` comes back as a string and goes in as one.** `pg` does that so
 * an exact decimal is not rounded through a float; every conversion is here, so
 * no caller has to remember.
 */

import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, IsNull, Repository } from 'typeorm';
import type {
  CaseEntityType,
  DetectionFeedbackSource,
  DetectionVerdict,
  TrustDetector,
} from '@jeiger/contracts';

import { DetectionFeedbackRow, DetectionModelRow, TrustDetectionRow } from './detection.entity.js';

/** What a detector recorded before anything was filed. */
export interface NewDetection {
  readonly detector: TrustDetector;
  readonly entityType: CaseEntityType;
  readonly entityId: string;
  /** `YYYY-MM-DD`, UTC. */
  readonly foundOn: string;
  readonly score: number;
  readonly threshold: number;
  readonly detail: string;
  readonly surface: string | null;
  readonly modelKey: string | null;
  readonly modelVersion: number | null;
}

export interface DetectionFilter {
  readonly detectors?: readonly TrustDetector[] | undefined;
  readonly entityType?: CaseEntityType | undefined;
  readonly entityId?: string | undefined;
  /** `true`: only rows that opened a case. `false`: only rows that did not. */
  readonly filed?: boolean | undefined;
  readonly verdict?: DetectionVerdict | undefined;
  readonly limit: number;
  readonly offset: number;
}

export interface DetectionWithFeedback {
  readonly detection: TrustDetectionRow;
  readonly feedback: DetectionFeedbackRow | null;
}

/** What the console counts — §31 row 4's "feedback dashboards". */
export interface DetectorTally {
  readonly detector: TrustDetector;
  readonly detections: number;
  readonly filed: number;
  readonly falsePositives: number;
  readonly truePositives: number;
}

@Injectable()
export class DetectionStore {
  constructor(
    @InjectRepository(TrustDetectionRow)
    private readonly detections: Repository<TrustDetectionRow>,
    @InjectRepository(DetectionModelRow)
    private readonly models: Repository<DetectionModelRow>,
    @InjectRepository(DetectionFeedbackRow)
    private readonly feedback: Repository<DetectionFeedbackRow>,
  ) {}

  /* ------------------------------------------------------------- findings */

  /**
   * Record a finding. `null` when this detector already found this today.
   *
   * The caller files a case **only** for a non-null answer, so a scan that runs
   * on every edit opens one case rather than fifty.
   */
  async record(input: NewDetection): Promise<string | null> {
    const rows: { id: string }[] = await this.detections.query(
      `INSERT INTO trust_detections
         (detector, entity_type, entity_id, found_on, score, threshold, detail, surface, model_key, model_version)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (detector, entity_type, entity_id, found_on) DO NOTHING
       RETURNING id`,
      [
        input.detector,
        input.entityType,
        input.entityId,
        input.foundOn,
        input.score.toFixed(3),
        input.threshold.toFixed(3),
        input.detail,
        input.surface,
        input.modelKey,
        input.modelVersion,
      ],
    );
    return rows[0]?.id ?? null;
  }

  /** Attach the case this finding opened. Never overwrites an earlier one. */
  async attachCase(detectionId: string, caseId: string): Promise<void> {
    await this.detections.update({ id: detectionId, caseId: IsNull() }, { caseId });
  }

  async findById(detectionId: string): Promise<TrustDetectionRow | null> {
    return this.detections.findOne({ where: { id: detectionId } });
  }

  /** Every finding a case carries — what a dismissal turns into feedback. */
  async forCase(caseId: string, manager?: EntityManager): Promise<TrustDetectionRow[]> {
    const repo = manager?.getRepository(TrustDetectionRow) ?? this.detections;
    return repo.find({ where: { caseId } });
  }

  async list(
    filter: DetectionFilter,
  ): Promise<{ rows: readonly DetectionWithFeedback[]; total: number }> {
    const query = this.detections
      .createQueryBuilder('d')
      .leftJoinAndMapOne('d.feedback', DetectionFeedbackRow, 'f', 'f.detection_id = d.id')
      .orderBy('d.created_at', 'DESC')
      .take(filter.limit)
      .skip(filter.offset);

    if (filter.detectors !== undefined && filter.detectors.length > 0) {
      query.andWhere('d.detector IN (:...detectors)', { detectors: [...filter.detectors] });
    }
    if (filter.entityType !== undefined) {
      query.andWhere('d.entity_type = :entityType', { entityType: filter.entityType });
    }
    if (filter.entityId !== undefined) {
      query.andWhere('d.entity_id = :entityId', { entityId: filter.entityId });
    }
    if (filter.filed !== undefined) {
      query.andWhere(filter.filed ? 'd.case_id IS NOT NULL' : 'd.case_id IS NULL');
    }
    if (filter.verdict !== undefined) {
      query.andWhere('f.verdict = :verdict', { verdict: filter.verdict });
    }

    const [rows, total] = await query.getManyAndCount();
    return {
      rows: rows.map((row) => {
        const { feedback, ...detection } = row as TrustDetectionRow & {
          feedback?: DetectionFeedbackRow | null;
        };
        return { detection: detection as TrustDetectionRow, feedback: feedback ?? null };
      }),
      total,
    };
  }

  /**
   * The per-detector tally the dashboard shows.
   *
   * One grouped statement rather than one query per detector: a console that
   * fanned out would be six round trips for a table nobody scrolls.
   */
  async tally(since: Date): Promise<readonly DetectorTally[]> {
    const rows: {
      detector: TrustDetector;
      detections: string;
      filed: string;
      false_positives: string;
      true_positives: string;
    }[] = await this.detections.query(
      `SELECT d.detector,
              count(*)                                                        AS detections,
              count(*) FILTER (WHERE d.case_id IS NOT NULL)                   AS filed,
              count(*) FILTER (WHERE f.verdict = 'false_positive')            AS false_positives,
              count(*) FILTER (WHERE f.verdict = 'true_positive')             AS true_positives
         FROM trust_detections d
         LEFT JOIN detection_feedback f ON f.detection_id = d.id
        WHERE d.created_at >= $1
        GROUP BY d.detector
        ORDER BY d.detector`,
      [since],
    );
    return rows.map((row) => ({
      detector: row.detector,
      detections: Number(row.detections),
      filed: Number(row.filed),
      falsePositives: Number(row.false_positives),
      truePositives: Number(row.true_positives),
    }));
  }

  /** Every detection about this account, newest first — the support dossier's. */
  async forEntity(
    entityType: CaseEntityType,
    entityId: string,
    limit: number,
  ): Promise<TrustDetectionRow[]> {
    return this.detections.find({
      where: { entityType, entityId },
      order: { createdAt: 'DESC' },
      take: limit,
    });
  }

  /**
   * `AUTH-6`: the findings about this account that **opened no case**, deleted.
   *
   * The split is `TrustDataRightsContributor`'s own, applied one level down. A
   * detection that opened a case is part of the record of a decision the
   * platform made, and the case it belongs to is kept for the reason that file
   * argues at length. A detection that opened *no* case is a machine's
   * unacted guess about somebody who has asked to be forgotten, and there is
   * nothing to weigh against deleting it.
   *
   * `detection_feedback` follows by `ON DELETE CASCADE`.
   */
  async eraseUnfiledFor(userId: string, manager?: EntityManager): Promise<number> {
    const repo = manager?.getRepository(TrustDetectionRow) ?? this.detections;
    const { affected } = await repo.delete({
      entityType: 'user',
      entityId: userId,
      caseId: IsNull(),
    });
    return affected ?? 0;
  }

  /** How many findings about this account are kept because they opened a case. */
  async filedCountFor(userId: string, manager?: EntityManager): Promise<number> {
    const repo = manager?.getRepository(TrustDetectionRow) ?? this.detections;
    return repo
      .createQueryBuilder('d')
      .where(`d.entity_type = 'user' AND d.entity_id = :userId AND d.case_id IS NOT NULL`, {
        userId,
      })
      .getCount();
  }

  /* ------------------------------------------------------------- feedback */

  /**
   * Record whether a person agreed.
   *
   * The `WHERE` on the `DO UPDATE` is the rule: a `moderator` row replaces
   * anything, a `case_decision` row replaces nothing that already exists. So a
   * moderator who marks a detector wrong and then closes the case keeps their
   * own answer, and a redelivered case decision changes nothing.
   */
  async recordFeedback(
    input: {
      readonly detectionId: string;
      readonly verdict: DetectionVerdict;
      readonly source: DetectionFeedbackSource;
      readonly actorId: string | null;
      readonly note: string | null;
    },
    manager?: EntityManager,
  ): Promise<void> {
    const repo = manager?.getRepository(DetectionFeedbackRow) ?? this.feedback;
    await repo.query(
      `INSERT INTO detection_feedback (detection_id, verdict, source, actor_id, note)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (detection_id) DO UPDATE
         SET verdict = EXCLUDED.verdict,
             source = EXCLUDED.source,
             actor_id = EXCLUDED.actor_id,
             note = EXCLUDED.note,
             updated_at = now()
       WHERE EXCLUDED.source = 'moderator'`,
      [input.detectionId, input.verdict, input.source, input.actorId, input.note],
    );
  }

  async feedbackFor(detectionId: string): Promise<DetectionFeedbackRow | null> {
    return this.feedback.findOne({ where: { detectionId } });
  }

  /* --------------------------------------------------------------- models */

  /** The live parameters for a detector, or `null` when nobody has written any. */
  async activeModel(key: string): Promise<DetectionModelRow | null> {
    return this.models.findOne({ where: { key, active: true } });
  }

  async modelHistory(key: string): Promise<DetectionModelRow[]> {
    return this.models.find({ where: { key }, order: { version: 'DESC' } });
  }

  async findModel(id: string): Promise<DetectionModelRow | null> {
    return this.models.findOne({ where: { id } });
  }

  /**
   * Write the next version of a model. Inactive, like a new `ai_prompts` row.
   *
   * The advisory lock is `PromptStore.createVersion`'s and for its reason: the
   * first version of a key has no row to take `FOR UPDATE`, so two writers
   * racing would both compute version 1 and one would lose to the unique
   * constraint with a 500 rather than a second version.
   */
  async createVersion(
    manager: EntityManager,
    key: string,
    params: unknown,
    notes: string | null,
    actorId: string,
  ): Promise<DetectionModelRow> {
    await manager.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`detection_model:${key}`]);
    const rows: { next: string }[] = await manager.query(
      `SELECT COALESCE(MAX(m.version), 0) + 1 AS next FROM detection_models m WHERE m.key = $1`,
      [key],
    );
    const repo = manager.getRepository(DetectionModelRow);
    return repo.save(
      repo.create({
        key,
        version: Number(rows[0]?.next ?? 1),
        paramsJson: params,
        notes,
        active: false,
        createdBy: actorId,
      }),
    );
  }

  /**
   * Make one version live. Deactivate first: the partial unique index on
   * `(key) WHERE active` refuses the other order.
   */
  async activate(manager: EntityManager, id: string): Promise<DetectionModelRow | null> {
    const repo = manager.getRepository(DetectionModelRow);
    const target = await repo.findOne({ where: { id } });
    if (target === null) return null;
    await repo.update({ key: target.key, active: true }, { active: false });
    await repo.update({ id }, { active: true });
    return repo.findOne({ where: { id } });
  }
}
