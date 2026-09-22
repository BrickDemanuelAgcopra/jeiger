/* oxlint-disable no-await-in-loop -- accounts are scored one at a time on purpose:
   each is four small reads, and a nightly job fanning them out would contend with
   people's own requests for the same connection pool (the P60 lesson). */
/**
 * The Deception Detector — "behavior/device risk scoring, model versioning"
 * (`TS-3`, P85b · TASK-085b; ADR-100; feature map §31 row 4).
 *
 * The one detector in `TRUST_DETECTORS` that is **not** a model. It is
 * `deceptionRisk`, a weighted count of seven facts about an account, and the
 * whole of it is a pure function in `@jeiger/contracts` — this class reads
 * rows, asks, writes, and files. That split is `assessLocationFix`'s and
 * `detectCheats`': the semantics can be argued with in a test that has no
 * database, and a console can preview a weight change before saving it.
 *
 * ## The facts come from four owners and one of them is another module's
 *
 * Reports received and cases actioned are this module's own tables. Location
 * findings are P70's, which is also this module's. Devices and the account's
 * age and verification are **`identity`'s**, and they arrive through
 * `ACCOUNT_SIGNALS`, which answers numbers and never rows.
 *
 * A fact that cannot be read is `null`, and `null` **raises nothing** —
 * `assessLocationFix`'s rule, in its own words: "an unknown half of any
 * comparison raises nothing… 'the edge sent no country' is not evidence". A
 * detector that read an outage as suspicion would open cases about everybody
 * the first time a replica could not reach a database.
 *
 * ## Which accounts are scored, and why not all of them
 *
 * The nightly pass scores accounts this module has **heard something about**
 * inside `trust.deception_lookback_days` — the union of its own three sources:
 * a report somebody filed, a case anybody opened (a detector opens them with no
 * report at all, so reports alone would miss exactly the accounts this rule is
 * for), or a P70 spoof finding. There is no "every account" query and there
 * must not be — `users` is `identity`'s, and a nightly full scan of it is a
 * table scan that grows for ever and would open cases about dormant accounts
 * nobody has noticed.
 *
 * The consequence is worth stating plainly rather than leaving to be
 * discovered: **an account nothing in this module has ever touched is never
 * scored**, so `new_account` + `device_shared` + `unverified_contact` alone
 * will not raise a case however heavily they are weighted. The detector answers
 * "is what we already noticed part of a pattern?", not "who looks suspicious?".
 *
 * ## The model is versioned, and the version is recorded on the finding
 *
 * `detection_models` holds `(key, version)` with one active row per key, which
 * is `ai_prompts`' arrangement. With **no** row the catalogued
 * `DEFAULT_DECEPTION_MODEL_PARAMS` is used and the finding records
 * `model_version NULL` — the honest statement that nobody has decided yet. A
 * finding always carries the version that produced it, which is what makes
 * `detection_feedback` a measurement of a *model* rather than of a feeling.
 *
 * ## It never decides
 *
 * A score past `trust.detector_thresholds.deception` opens a case. That is all.
 * `TS-2`'s actions are a moderator's, and there is no code path here that could
 * take one.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  deceptionNote,
  deceptionRisk,
  DECEPTION_MODEL_KEY,
  DEFAULT_DECEPTION_MODEL_PARAMS,
  DeceptionModelParamsSchema,
  detectorReason,
  type DeceptionAssessment,
  type DeceptionFacts,
  type DeceptionModelParams,
} from '@jeiger/contracts';

import {
  ACCOUNT_SIGNALS,
  type AccountSignalsPort,
} from '../../identity/account/account-signals.port.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { CaseStore } from '../cases/case.store.js';
import { ReportStore } from '../reports/report.store.js';
import { PersonVerificationStore } from '../verification/person-verification.store.js';
import { DetectionStore } from './detection.store.js';
import { TRUST_DETECTIONS, type TrustDetectionsPort } from './trust-detections.port.js';

export const DECEPTION_DETECTOR = 'trust.deception';

/** How many accounts one nightly pass will look at. A ceiling, not a target. */
const SCAN_CANDIDATE_LIMIT = 5_000;

export interface DeceptionScanSummary {
  readonly scored: number;
  readonly findings: number;
  readonly filed: number;
}

/** The parameters in force, and which version they came from. */
interface ActiveModel {
  readonly params: DeceptionModelParams;
  /** `null`: no version has been written and the catalogued default is in use. */
  readonly version: number | null;
}

@Injectable()
export class DeceptionService {
  private readonly logger = new Logger(DeceptionService.name);

  constructor(
    private readonly config: ConfigStore,
    private readonly store: DetectionStore,
    private readonly cases: CaseStore,
    private readonly reports: ReportStore,
    private readonly verification: PersonVerificationStore,
    @Inject(ACCOUNT_SIGNALS) private readonly signals: AccountSignalsPort,
    @Inject(TRUST_DETECTIONS) private readonly trust: TrustDetectionsPort,
  ) {}

  /**
   * Score one account, and **file a case** when the score reaches the threshold.
   *
   * It is not a preview and must not be wired to one: it records a
   * `trust_detections` row and opens a Trust & Safety case about a real person.
   * A "what would this model say?" button belongs on a method that does
   * neither, and building one means passing the weights to `deceptionRisk`
   * without going near {@link file}.
   *
   * It answers the assessment for the caller's own tests; nothing user-facing
   * ever sees it, for `LocationFixService`'s reason — a detector whose answer a
   * caller can read is a detector a caller can probe.
   */
  async score(userId: string, now: Date = new Date()): Promise<DeceptionAssessment | null> {
    return (await this.assess(userId, now))?.assessment ?? null;
  }

  /** {@link score}, and whether a case was opened. The scan's summary needs both. */
  private async assess(
    userId: string,
    now: Date,
  ): Promise<{ assessment: DeceptionAssessment; filed: boolean } | null> {
    const [model, lookbackDays] = await Promise.all([
      this.activeModel(),
      this.config.get('trust.deception_lookback_days'),
    ]);

    const facts = await this.factsFor(userId, lookbackDays, now);
    if (facts === null) return null;

    const assessment = deceptionRisk(facts, model.params);
    const threshold = await this.threshold();
    if (threshold === null || assessment.score < threshold) {
      return { assessment, filed: false };
    }

    const filed = await this.file(userId, assessment, threshold, model, now);
    return { assessment, filed };
  }

  /**
   * The nightly pass. Never throws: a scan that fell over halfway through has
   * scored everybody it reached, and the next one starts again.
   */
  async scan(now: Date = new Date()): Promise<DeceptionScanSummary> {
    const threshold = await this.threshold();
    if (threshold === null) {
      this.logger.debug?.(
        'trust.detector_thresholds has no deception entry; the nightly scan scored nobody.',
      );
      return { scored: 0, findings: 0, filed: 0 };
    }

    const lookbackDays = await this.config.get('trust.deception_lookback_days');
    const since = new Date(now.getTime() - lookbackDays * 86_400_000);
    const candidates = await this.candidates(since);

    let scored = 0;
    let findings = 0;
    let filed = 0;
    for (const userId of candidates) {
      try {
        const outcome = await this.assess(userId, now);
        if (outcome === null) continue;
        scored += 1;
        if (outcome.assessment.score < threshold) continue;
        findings += 1;
        if (outcome.filed) filed += 1;
      } catch (error) {
        this.logger.warn(`the deception scan could not score ${userId}: ${describe(error)}`);
      }
    }

    if (findings > 0) {
      this.logger.warn(
        `deception scan over ${String(candidates.length)} account(s): ${String(findings)} finding(s), ${String(filed)} filed`,
      );
    }
    return { scored, findings, filed };
  }

  /* ----------------------------------------------------------------- parts */

  /**
   * Who is worth scoring — the union of this module's three own sources.
   *
   * **Reports** are somebody complaining. **Cases** are not the same thing: a
   * detector opens one with no report at all (P70's spoof check does exactly
   * that, and so does this class), so an account the platform has plainly
   * noticed could otherwise never be scored. **Spoof findings** are the third,
   * because `location_flagged` is a signal this rule weighs and an account
   * carrying one must be reachable by the rule that weighs it.
   *
   * A source that cannot be read contributes nothing rather than failing the
   * pass: a scan that reached two of three has scored everybody it could, and
   * the next one starts again.
   */
  private async candidates(since: Date): Promise<string[]> {
    const sinceDay = since.toISOString().slice(0, 10);
    const [reported, cased, spoofed] = await Promise.all([
      this.reports.reportedUsersSince(since, SCAN_CANDIDATE_LIMIT).catch((error: unknown) => {
        this.logger.warn(`the deception scan could not read reports: ${describe(error)}`);
        return [] as string[];
      }),
      this.cases.caseSubjectsSince('user', since, SCAN_CANDIDATE_LIMIT).catch((error: unknown) => {
        this.logger.warn(`the deception scan could not read cases: ${describe(error)}`);
        return [] as string[];
      }),
      this.verification
        .usersWithFindingsSince(sinceDay, SCAN_CANDIDATE_LIMIT)
        .catch((error: unknown) => {
          this.logger.warn(`the deception scan could not read spoof findings: ${describe(error)}`);
          return [] as string[];
        }),
    ]);
    return [...new Set([...reported, ...cased, ...spoofed])].slice(0, SCAN_CANDIDATE_LIMIT);
  }

  /**
   * Everything the rule needs, from four owners.
   *
   * `ACCOUNT_SIGNALS` answering `null` means the account is gone, and a gone
   * account is not scored at all — the rest of the facts would be about
   * nobody. Every *other* failure leaves its own fields `null`, which raises
   * nothing.
   */
  private async factsFor(
    userId: string,
    lookbackDays: number,
    now: Date,
  ): Promise<DeceptionFacts | null> {
    const since = new Date(now.getTime() - lookbackDays * 86_400_000);
    const sinceDay = since.toISOString().slice(0, 10);

    const account = await this.signals.signalsFor(userId, now);
    if (account === null) return null;

    const [reportsReceived, actionedCases, locationFindings] = await Promise.all([
      this.reports.countAbout('user', userId, since).catch(() => null),
      this.cases.countActionedAbout('user', userId, since).catch(() => null),
      this.verification.countFindingsSince(userId, sinceDay).catch(() => null),
    ]);

    return {
      accountAgeHours: account.accountAgeHours,
      deviceCount: account.deviceCount,
      sharedDeviceCount: account.sharedDeviceCount,
      emailVerified: account.emailVerified,
      phoneVerified: account.phoneVerified,
      reportsReceived,
      actionedCases,
      locationFindings,
    };
  }

  /**
   * `trust.detector_thresholds.deception`, or `null`.
   *
   * The key has **no default**, so an unset one is a refusal rather than a
   * number — which is what makes "this platform has not decided when to open a
   * case about somebody" the shipped state rather than something to deduce.
   */
  private async threshold(): Promise<number | null> {
    try {
      const thresholds = await this.config.get('trust.detector_thresholds');
      const value = thresholds['deception'];
      return typeof value === 'number' && !Number.isNaN(value) ? value : null;
    } catch {
      return null;
    }
  }

  /**
   * The live weights, parsed rather than cast.
   *
   * A row whose `params_json` does not parse falls back to the catalogued
   * default and says so: the alternative is a detector that scores everybody 0
   * (or throws) because somebody saved a malformed model, which is a silent
   * failure of a safety feature.
   */
  private async activeModel(): Promise<ActiveModel> {
    let row = null;
    try {
      row = await this.store.activeModel(DECEPTION_MODEL_KEY);
    } catch (error) {
      this.logger.warn(`could not read the deception model; using the default: ${describe(error)}`);
    }
    if (row === null) return { params: DEFAULT_DECEPTION_MODEL_PARAMS, version: null };

    const parsed = DeceptionModelParamsSchema.safeParse(row.paramsJson);
    if (!parsed.success) {
      this.logger.error(
        `detection_models ${DECEPTION_MODEL_KEY} v${String(row.version)} does not parse; using the catalogued default`,
      );
      return { params: DEFAULT_DECEPTION_MODEL_PARAMS, version: null };
    }
    return { params: parsed.data, version: row.version };
  }

  /** Record the finding, then open a case for a row this call inserted. */
  private async file(
    userId: string,
    assessment: DeceptionAssessment,
    threshold: number,
    model: ActiveModel,
    now: Date,
  ): Promise<boolean> {
    const detectionId = await this.store.record({
      detector: 'deception',
      entityType: 'user',
      entityId: userId,
      foundOn: now.toISOString().slice(0, 10),
      score: assessment.score,
      threshold,
      detail: deceptionNote(assessment, model.version ?? 0),
      surface: 'deception_scan',
      modelKey: model.version === null ? null : DECEPTION_MODEL_KEY,
      modelVersion: model.version,
    });
    if (detectionId === null) return false;

    try {
      const reasons = await this.config
        .get('trust.detector_reasons')
        .catch(() => ({}) as Record<string, string>);
      const filed = await this.trust.open({
        entityType: 'user',
        entityId: userId,
        reason: detectorReason('deception', reasons),
        detector: DECEPTION_DETECTOR,
        note: deceptionNote(assessment, model.version ?? 0),
      });
      await this.store.attachCase(detectionId, filed.caseId);
      return true;
    } catch (error) {
      this.logger.error(
        `deception finding ${detectionId} recorded but not filed: ${describe(error)}`,
      );
      return false;
    }
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
