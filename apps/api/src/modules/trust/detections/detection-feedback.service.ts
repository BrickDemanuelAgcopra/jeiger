/* oxlint-disable no-await-in-loop -- a case carries a handful of detections and each
   is one upsert; a Promise.all over them would only add contention for no latency. */
/**
 * Whether a person agreed with a detector — feature map §31 row 4's "feedback
 * dashboards" (`TS-3`, P85b · TASK-085b; ADR-100).
 *
 * `PRD TS-3` asks for "tunable thresholds", and a threshold nobody can measure
 * is not tunable, it is guessable. This is the measurement: one row per
 * detection saying whether the finding was right, and a tally the console reads
 * per detector.
 *
 * ## Two sources, and only one of them is a person
 *
 * **`case_decision` is derived.** A moderator who dismisses a case the detector
 * opened has said the detector was wrong, whether or not they were thinking
 * about the detector; one who actions it has said it was right. That is a good
 * signal and a slightly lossy one — a case can also be dismissed because the
 * subject deleted their account or because it duplicated another — so the
 * source is recorded and a dashboard can separate the two.
 *
 * **`moderator` is explicit**, from `/admin/trust/detections/:id/feedback`. It
 * replaces a derived row and is never replaced by one, which is a `WHERE` on
 * the upsert rather than a read-then-write, so two moderators acting at once
 * cannot lose an answer.
 *
 * ## The derivation runs after the decision's transaction, and never fails it
 *
 * A case decision is an enforcement action, an `admin_audit` row and a status
 * change committing together. Feedback is a measurement *about* that decision
 * and has no business being inside it: a detector's bookkeeping must never be
 * able to roll back a suspension. So `CaseService.decide` calls this after the
 * commit, and every failure here is a logged warning.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import type { CaseStatus, DetectionVerdict } from '@jeiger/contracts';

import { DetectionStore } from './detection.store.js';

@Injectable()
export class DetectionFeedbackService {
  private readonly logger = new Logger(DetectionFeedbackService.name);

  constructor(private readonly store: DetectionStore) {}

  /**
   * Turn a closed case into feedback on every detection that opened it.
   *
   * Never throws. A case the detectors had nothing to do with produces no rows
   * and costs one indexed read, which is why this is called unconditionally
   * rather than behind a "was this a detection?" flag somebody could forget.
   */
  async fromCaseDecision(caseId: string, status: CaseStatus): Promise<void> {
    const verdict: DetectionVerdict | null =
      status === 'dismissed' ? 'false_positive' : status === 'actioned' ? 'true_positive' : null;
    if (verdict === null) return;

    try {
      const detections = await this.store.forCase(caseId);
      for (const detection of detections) {
        await this.store.recordFeedback({
          detectionId: detection.id,
          verdict,
          source: 'case_decision',
          // The moderator decided the *case*; they did not judge the detector.
          // Recording them as the author of a verdict they never gave would be
          // a false attribution on a row somebody may be shown.
          actorId: null,
          note: null,
        });
      }
      if (detections.length > 0) {
        this.logger.debug?.(
          `case ${caseId} ${status}: ${String(detections.length)} detection(s) recorded as ${verdict}`,
        );
      }
    } catch (error) {
      // The decision has already committed. This is bookkeeping.
      this.logger.warn(`could not record detector feedback for case ${caseId}: ${describe(error)}`);
    }
  }

  /**
   * A moderator saying so explicitly. Replaces a derived verdict.
   *
   * Throws on a database failure, unlike {@link fromCaseDecision}: here
   * somebody is watching a form and is owed an answer. The caller passes the
   * `manager` of the transaction that also writes the `admin_audit` row, so a
   * verdict never exists without the record of who gave it.
   */
  async record(
    detectionId: string,
    verdict: DetectionVerdict,
    actorId: string,
    note: string | null,
    manager?: EntityManager,
  ): Promise<void> {
    await this.store.recordFeedback(
      {
        detectionId,
        verdict,
        source: 'moderator',
        actorId,
        note,
      },
      manager,
    );
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
