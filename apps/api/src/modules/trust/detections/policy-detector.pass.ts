/* oxlint-disable no-await-in-loop -- a submission produces at most five findings and
   each is one insert plus one case; running them together would open two cases for
   one subject in the window `cases_open_entity_unique` exists to close, and would
   contend with the caller's own request for the same pool (the P60 lesson). */
/**
 * `POLICY_SCAN`, with `TS-3`'s detectors behind it (P85b · TASK-085b;
 * ADR-100; feature map §31 rows 4 and 5).
 *
 * This is what `PolicyScanService`'s header has said since P25 would happen:
 * "`TS-3`'s detectors — spam, fake profiles, scam solicitation, hate, the
 * Deception Detector — are P85's, none of them exists, and none of them is
 * invented here. What exists instead is the *deterministic* half, which would
 * still be worth running after P85 lands."
 *
 * ## It composes; it does not replace
 *
 * `PolicyScanService` runs **first and always**, and its findings are kept
 * whatever the detectors say. A model is the wrong tool for "this listing has a
 * phone number in the description", it costs money to ask, and it is slower
 * than a regular expression — so the rules-only half keeps its place at the
 * front, exactly as `RulesOnlyModerationPass` does inside `MediaDetectorPass`.
 * Every existing caller keeps injecting the same token and not one of them
 * changed.
 *
 * ## Two acts, and enforcement is not one of them
 *
 * `trust.detector_flag_thresholds` **annotates** — the finding joins the list a
 * reviewer already sees. `trust.detector_thresholds` **opens a Trust & Safety
 * case** so somebody decides. Nothing here warns, removes, restricts, suspends
 * or bans: `TS-2`'s thirteen actions are a moderator's on a case, and
 * `detectors-never-enforce.test.ts` sweeps this folder for one.
 *
 * ## A scan of something that does not exist yet cannot open a case
 *
 * `GroupApprovalService.submit` scans and *then* inserts, so there is no id for
 * a case to be about. That is not a gap — an item in an approval queue is
 * already in front of a reviewer, which is what a case would have achieved — so
 * a subject-less scan produces findings and never files. `PolicyScanSubject`
 * says so on the field.
 *
 * ## The confidence is the score now, and that changes a rendering
 *
 * `PolicyFinding.confidence` was 1 for every finding until this prompt, because
 * every producer was a rule that either matched or did not. It is now the
 * model's number for a detector finding, which is what `PolicyScanResult.score`
 * was always meant to let a queue sort by.
 *
 * ## It never throws and never blocks
 *
 * Every failure — an unreachable config store, a refused model, a database that
 * would not take the finding — resolves to the rules-only answer, logged. A
 * submission that was refused because an advisory scan was unwell would be an
 * outage caused by a feature whose whole job is to be helpful.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  detectorReason,
  detectorsFor,
  locateEvidence,
  trustDetectionOutcome,
  trustDetectorsActive,
  TEXT_TRUST_DETECTORS,
  WHOLE_SUBMISSION_FIELD,
  type ConfigContext,
  type PolicyFinding,
  type PolicyFindingKind,
  type PolicyScanResult,
  type TrustDetectorSignal,
  type TrustDetectorThresholds,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import type { PolicyScanPort, PolicyScanSubject } from '../policy/policy-scan.port.js';
import { PolicyScanService } from '../policy/policy-scan.service.js';
import { TRUST_DETECTIONS, type TrustDetectionsPort } from './trust-detections.port.js';
import { DetectionStore } from './detection.store.js';
import { TextDetectorService } from './text-detector.service.js';

/** What the case's evidence names as the finder. `rps.cheat_scan`'s shape. */
export const TEXT_DETECTOR_PREFIX = 'trust.text_detector';

@Injectable()
export class PolicyDetectorPass implements PolicyScanPort {
  private readonly logger = new Logger(PolicyDetectorPass.name);

  constructor(
    private readonly rules: PolicyScanService,
    private readonly detectors: TextDetectorService,
    private readonly store: DetectionStore,
    private readonly config: ConfigStore,
    @Optional() @Inject(TRUST_DETECTIONS) private readonly trust: TrustDetectionsPort | null = null,
  ) {}

  async scan(subject: PolicyScanSubject, context: ConfigContext = {}): Promise<PolicyScanResult> {
    const base = await this.rules.scan(subject, context);

    let findings: readonly PolicyFinding[];
    try {
      findings = await this.detect(subject, context);
    } catch (error) {
      this.logger.warn(
        `the ${subject.surface} detectors could not run; reporting the rules-only findings: ${describe(error)}`,
      );
      return base;
    }

    const all = [...base.findings, ...findings];
    return {
      findings: all,
      score: all.reduce((worst, finding) => Math.max(worst, finding.confidence), 0),
    };
  }

  /** The detector half. Answers `[]` for every way it is off or unwell. */
  private async detect(
    subject: PolicyScanSubject,
    context: ConfigContext,
  ): Promise<readonly PolicyFinding[]> {
    const entityType = subject.subject?.entityType ?? null;
    const [fileThresholds, flagThresholds] = await Promise.all([
      this.thresholds('trust.detector_thresholds', context),
      this.thresholds('trust.detector_flag_thresholds', context),
    ]);

    /*
     * Asked before the model is, and narrowed by the subject: a deployment that
     * has configured only `fake_review` must not send a group description
     * anywhere. This is the switch that makes "nothing configured" mean "no
     * text left the building" rather than "the answer was discarded".
     */
    if (!trustDetectorsActive(fileThresholds, flagThresholds, detectorsFor(entityType))) {
      return [];
    }

    const reading = await this.detectors.read({
      surface: subject.surface,
      fields: subject.fields,
      entityType,
      country: context.region,
    });
    if (reading === null) return [];

    /*
     * `TEXT_TRUST_DETECTORS`, never the whole catalogue.
     *
     * `deception` lists `user` among its subjects, so a *profile* scan that
     * passed all six would let this prompt's `deception` score open a case
     * under `model_key = trust.detectors` — and take that day's
     * `trust_detections_unique` row, which would silently stop the real
     * Deception Detector filing its own finding for the same account. The
     * argument's own header says so; this is the call it is about.
     */
    const outcome = trustDetectionOutcome(
      reading.answer.scores,
      fileThresholds,
      flagThresholds,
      entityType,
      TEXT_TRUST_DETECTORS,
    );

    /*
     * A detector that reached **both** maps appears once. The case is the
     * stronger act and the finding is the same sentence either way, so
     * rendering it twice would put one model answer into a reviewer's list two
     * times and count it twice in `PolicyScanResult.score`.
     */
    const seen = new Set<string>();
    const findings: PolicyFinding[] = [];
    for (const signal of [...outcome.filed, ...outcome.flagged]) {
      if (seen.has(signal.detector)) continue;
      seen.add(signal.detector);
      findings.push(this.finding(signal, reading.answer.evidence, subject.fields));
    }

    if (outcome.filed.length > 0) {
      await this.file(subject, outcome.filed, reading, context);
    }

    return findings;
  }

  /** One finding, with the model's quotation only where it is really there. */
  private finding(
    signal: TrustDetectorSignal,
    evidence: Readonly<Record<string, string>> | undefined,
    fields: Readonly<Record<string, string | null | undefined>>,
  ): PolicyFinding {
    const quote = evidence?.[signal.detector];
    const located = quote === undefined ? null : locateEvidence(quote, fields);
    return {
      // Every text detector is a `POLICY_FINDING_KINDS` member by
      // `TEXT_TRUST_DETECTORS`' `satisfies`, and `deception` cannot reach here
      // because that is the list `detect` hands `trustDetectionOutcome`.
      kind: signal.detector as PolicyFindingKind,
      field: located?.field ?? WHOLE_SUBMISSION_FIELD,
      excerpt: located?.excerpt ?? '',
      confidence: signal.score,
    };
  }

  /**
   * Record each finding, then open a case for the ones this call inserted.
   *
   * Recorded first and filed second — `LocationFixService.file`'s order, for
   * its reason: a filing that failed leaves a row with `case_id NULL` that the
   * console shows as "not filed", which is a better failure than a finding
   * that vanished. The per-day UNIQUE is what makes fifty edits one case.
   *
   * Nothing here throws. A detector that could fail a submission would be the
   * blocking scan this whole design refuses to be.
   */
  private async file(
    subject: PolicyScanSubject,
    signals: readonly TrustDetectorSignal[],
    reading: { readonly promptKey: string; readonly promptVersion: number },
    context: ConfigContext,
  ): Promise<void> {
    const target = subject.subject;
    if (target === undefined) {
      /*
       * A score past the filing threshold on something with no id. The finding
       * still reaches the reviewer — it is in the returned list — and this line
       * is what stops that being silent.
       */
      this.logger.debug?.(
        `${subject.surface}: ${String(signals.length)} detector finding(s) reached the filing threshold, but the scan carried no subject, so no case was opened.`,
      );
      return;
    }

    const reasons = await this.config
      .get('trust.detector_reasons', context)
      .catch(() => ({}) as Record<string, string>);
    const foundOn = new Date().toISOString().slice(0, 10);

    for (const signal of signals) {
      try {
        const detectionId = await this.store.record({
          detector: signal.detector,
          entityType: target.entityType,
          entityId: target.entityId,
          foundOn,
          score: signal.score,
          threshold: signal.threshold,
          detail: `Scored ${signal.score.toFixed(2)} against a threshold of ${signal.threshold.toFixed(2)} on ${subject.surface}.`,
          surface: subject.surface,
          modelKey: reading.promptKey,
          modelVersion: reading.promptVersion,
        });
        if (detectionId === null) continue;
        if (this.trust === null) {
          this.logger.warn(
            `TRUST_DETECTIONS is not available; detection ${detectionId} was recorded and not filed`,
          );
          continue;
        }

        const filed = await this.trust.open({
          entityType: target.entityType,
          entityId: target.entityId,
          reason: detectorReason(signal.detector, reasons),
          detector: `${TEXT_DETECTOR_PREFIX}.${signal.detector}`,
          /*
           * Facts and numbers, never a verdict, and **never the text**. The
           * quotation is already on the finding the reviewer sees beside the
           * queue item; putting it here as well would copy somebody's words
           * into a second table with a different retention.
           */
          note: `${signal.detector.replaceAll('_', '/')} scored ${signal.score.toFixed(2)} on this ${target.entityType} (threshold ${signal.threshold.toFixed(2)}, prompt ${reading.promptKey} v${String(reading.promptVersion)}).`,
        });
        await this.store.attachCase(detectionId, filed.caseId);
      } catch (error) {
        this.logger.error(
          `could not file the ${signal.detector} detection on ${target.entityType} ${target.entityId}: ${describe(error)}`,
        );
      }
    }
  }

  /**
   * A threshold map, or an empty one.
   *
   * Both keys ship with **no default**, so `ConfigStore.get` refuses rather
   * than inventing a number — which is the behaviour that makes "a safety
   * decision has no default" enforceable. An unset key therefore reads as "no
   * detector acts", never as an outage.
   */
  private async thresholds(
    key: 'trust.detector_thresholds' | 'trust.detector_flag_thresholds',
    context: ConfigContext,
  ): Promise<TrustDetectorThresholds> {
    try {
      return await this.config.get(key, context);
    } catch {
      return {};
    }
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
