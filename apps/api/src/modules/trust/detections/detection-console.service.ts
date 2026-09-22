/**
 * What the Spam/Fraud/Deception console reads and writes (`TS-3`, P85b ·
 * TASK-085b; feature map §31 row 4, §40).
 *
 * Three things, and a fourth this deliberately does not do:
 *
 * 1. **The findings**, filtered and paged.
 * 2. **The tally** — per detector, how many findings, how many opened a case,
 *    and how many a person then judged right or wrong. That is what makes
 *    `PRD TS-3`'s "tunable thresholds" tunable with evidence.
 * 3. **The model versions** — `detection_models`, written exactly as
 *    `PromptService` writes an `ai_prompts` row: create a version, then
 *    activate it, each in its own transaction with its own `admin_audit` row.
 * 4. It **cannot act on a subject**. Warning, removing or suspending is
 *    `AdminCasesController`'s, behind the queue permission that desk requires.
 *    A second door with a different guard is the thing P55 warned about.
 *
 * ## The thresholds are explained here and edited elsewhere
 *
 * `trust.detector_thresholds` is a `config` row, and Settings is the editor
 * every config row already has. The dashboard resolves and shows them so the
 * counts are read beside the numbers that produced them — P54's rule, "a rule
 * another surface owns is explained, not edited" — and a console that kept its
 * own copy would drift the first time somebody used the other one.
 *
 * ## A rate nobody has measured is `null`, never zero
 *
 * `falsePositiveRate` is false positives over the findings a *person* judged.
 * With nothing judged it is `null`: a detector that has never been checked
 * reporting "0% false positives" is the most misleading number this console
 * could show, and it would be the number every fresh deployment starts with.
 */

import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import {
  DECEPTION_MODEL_KEY,
  DEFAULT_DECEPTION_MODEL_PARAMS,
  DeceptionModelParamsSchema,
  type DetectionVerdict,
  type TrustDetectorThresholds,
} from '@jeiger/contracts';

import { AuditService } from '../../config/audit.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import type {
  DetectionListQueryDto,
  DetectionModelHistoryResponse,
  DetectionModelResponse,
  DetectionPageResponse,
  DetectorDashboardResponse,
} from '../dto/detection.dto.js';
import { DetectionFeedbackService } from './detection-feedback.service.js';
import { DetectionStore } from './detection.store.js';

export const DETECTION_AUDIT_ENTITY_TYPE = 'detection';

export const DETECTION_AUDIT_ACTIONS = {
  feedback: 'detection.feedback',
  modelCreate: 'detection_model.version.create',
  modelActivate: 'detection_model.activate',
} as const;

/**
 * The keys a version may be written for.
 *
 * A closed list, and short: a `detection_models` row is only meaningful where
 * something parses it, and today that is the Deception Detector alone. An
 * arbitrary key would let somebody write a model nothing ever reads and then
 * wonder why nothing changed — `ai_prompts`' open key space works because the
 * key is looked up by a config row, and this one is not.
 */
const MODEL_KEYS: readonly string[] = [DECEPTION_MODEL_KEY];

/** How each key's parameters are parsed. A body that does not parse is a 400. */
const MODEL_SCHEMAS = { [DECEPTION_MODEL_KEY]: DeceptionModelParamsSchema } as const;

/** What a key's parameters are when nobody has written a version. */
const MODEL_DEFAULTS: Record<string, unknown> = {
  [DECEPTION_MODEL_KEY]: DEFAULT_DECEPTION_MODEL_PARAMS,
};

@Injectable()
export class DetectionConsoleService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: DetectionStore,
    private readonly feedback: DetectionFeedbackService,
    private readonly config: ConfigStore,
    private readonly audit: AuditService,
  ) {}

  async list(query: DetectionListQueryDto): Promise<DetectionPageResponse> {
    const { rows, total } = await this.store.list({
      detectors: query.detector,
      entityType: query.entityType,
      entityId: query.entityId,
      filed: query.filed,
      verdict: query.verdict,
      limit: query.limit ?? 25,
      offset: query.offset ?? 0,
    });

    return {
      items: rows.map(({ detection, feedback }) => ({
        id: detection.id,
        detector: detection.detector,
        entityType: detection.entityType,
        entityId: detection.entityId,
        foundOn: detection.foundOn,
        score: Number(detection.score),
        threshold: Number(detection.threshold),
        detail: detection.detail,
        surface: detection.surface,
        modelKey: detection.modelKey,
        modelVersion: detection.modelVersion,
        caseId: detection.caseId,
        createdAt: detection.createdAt.toISOString(),
        feedback:
          feedback === null
            ? null
            : {
                verdict: feedback.verdict,
                source: feedback.source,
                note: feedback.note,
                at: feedback.updatedAt.toISOString(),
              },
      })),
      total,
    };
  }

  async dashboard(days: number): Promise<DetectorDashboardResponse> {
    const since = new Date(Date.now() - days * 86_400_000);
    const [tally, thresholds, flagThresholds] = await Promise.all([
      this.store.tally(since),
      this.thresholds('trust.detector_thresholds'),
      this.thresholds('trust.detector_flag_thresholds'),
    ]);

    return {
      days,
      thresholds,
      flagThresholds,
      detectors: tally.map((row) => {
        const judged = row.falsePositives + row.truePositives;
        return {
          detector: row.detector,
          detections: row.detections,
          filed: row.filed,
          falsePositives: row.falsePositives,
          truePositives: row.truePositives,
          falsePositiveRate: judged === 0 ? null : row.falsePositives / judged,
        };
      }),
    };
  }

  /**
   * A moderator saying the detector was right or wrong.
   *
   * The verdict and its `admin_audit` row commit **together** — CLAUDE.md's
   * rule for every admin mutation, and it matters more here than usual: a
   * moderator's verdict replaces a derived one and is never replaced back, so
   * one written without its audit row is a permanent change to a measurement
   * with nobody's name on it.
   */
  async recordFeedback(
    detectionId: string,
    verdict: DetectionVerdict,
    actorId: string,
    note: string | null,
  ): Promise<void> {
    const detection = await this.store.findById(detectionId);
    if (detection === null) throw new NotFoundException('No such detection.');
    const before = await this.store.feedbackFor(detectionId);

    await this.dataSource.transaction(async (manager) => {
      await this.feedback.record(detectionId, verdict, actorId, note, manager);
      await this.audit.record(
        {
          actorId,
          action: DETECTION_AUDIT_ACTIONS.feedback,
          entityType: DETECTION_AUDIT_ENTITY_TYPE,
          entityId: detectionId,
          before: before === null ? null : { verdict: before.verdict, source: before.source },
          after: { verdict, source: 'moderator', detector: detection.detector, note },
        },
        manager,
      );
    });
  }

  /* --------------------------------------------------------------- models */

  async modelHistory(key: string): Promise<DetectionModelHistoryResponse> {
    this.assertKnownKey(key);
    const versions = await this.store.modelHistory(key);
    return {
      key,
      versions: versions.map(toModelResponse),
      catalogued: MODEL_DEFAULTS[key] ?? null,
    };
  }

  /**
   * Write the next version. **Inactive**, like a new prompt.
   *
   * Two steps rather than one for `PromptService.createVersion`'s reason: a
   * version somebody is drafting and a version that is scoring everybody are
   * different decisions, and folding them together means every typo is live.
   */
  async createModelVersion(
    key: string,
    params: unknown,
    notes: string | null,
    actorId: string,
  ): Promise<DetectionModelResponse> {
    this.assertKnownKey(key);
    const schema = MODEL_SCHEMAS[key as keyof typeof MODEL_SCHEMAS];
    const parsed = schema.safeParse(params);
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'Those are not parameters this detector can use.',
        issues: parsed.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      });
    }

    return this.dataSource.transaction(async (manager) => {
      const created = await this.store.createVersion(manager, key, parsed.data, notes, actorId);
      await this.audit.record(
        {
          actorId,
          action: DETECTION_AUDIT_ACTIONS.modelCreate,
          entityType: DETECTION_AUDIT_ENTITY_TYPE,
          entityId: created.id,
          // No `before`: a version is never rewritten, so it replaced nothing.
          before: null,
          after: { key: created.key, version: created.version, params: parsed.data },
        },
        manager,
      );
      return toModelResponse(created);
    });
  }

  async activateModel(id: string, actorId: string): Promise<DetectionModelResponse> {
    const target = await this.store.findModel(id);
    if (target === null) throw new NotFoundException('No such detection model version.');
    const previous = await this.store.activeModel(target.key);

    return this.dataSource.transaction(async (manager) => {
      const activated = await this.store.activate(manager, id);
      /* c8 ignore next -- the row was read a moment ago; the guard is for a delete between. */
      if (activated === null) throw new NotFoundException('No such detection model version.');

      await this.audit.record(
        {
          actorId,
          action: DETECTION_AUDIT_ACTIONS.modelActivate,
          entityType: DETECTION_AUDIT_ENTITY_TYPE,
          entityId: activated.id,
          before: previous === null ? null : { version: previous.version },
          after: { key: activated.key, version: activated.version },
        },
        manager,
      );
      return toModelResponse(activated);
    });
  }

  private assertKnownKey(key: string): void {
    if (!MODEL_KEYS.includes(key)) {
      throw new NotFoundException(
        `No detector reads a model called "${key}". The keys with a reader are: ${MODEL_KEYS.join(', ')}.`,
      );
    }
  }

  /** The live map, or an empty one — both keys ship with no default. */
  private async thresholds(
    key: 'trust.detector_thresholds' | 'trust.detector_flag_thresholds',
  ): Promise<TrustDetectorThresholds> {
    try {
      return await this.config.get(key);
    } catch {
      return {};
    }
  }
}

function toModelResponse(row: {
  id: string;
  key: string;
  version: number;
  paramsJson: unknown;
  notes: string | null;
  active: boolean;
  createdAt: Date;
}): DetectionModelResponse {
  return {
    id: row.id,
    key: row.key,
    version: row.version,
    params: row.paramsJson,
    notes: row.notes,
    active: row.active,
    createdAt: row.createdAt.toISOString(),
  };
}
