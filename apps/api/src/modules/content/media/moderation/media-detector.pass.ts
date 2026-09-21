/**
 * The moderation pipeline, with detectors — `MED-1` (P85a · TASK-085a;
 * ADR-099; feature map §17 row 4, §31 row 4).
 *
 * This is what `moderation.tokens.ts` has been waiting for since P17: "P85
 * replaces the implementation, and every caller must keep injecting the same
 * thing."
 *
 * ## It composes; it does not replace
 *
 * `RulesOnlyModerationPass` runs **first**, and if it has an answer that answer
 * stands. A model is the wrong tool for "these are the bytes we rejected last
 * week", it costs money to ask, and it is slower than an indexed lookup — so
 * the deterministic half keeps its place at the front rather than being
 * superseded by a cleverer one. `moderation.media_review_required` still holds
 * everything, and a previously-rejected hash is still refused, whether or not
 * a single detector is configured.
 *
 * ## Two acts, and rejection is not one of them
 *
 * `moderation.thresholds` holds an item **pending** so a person looks at it;
 * `moderation.blur_thresholds` marks it **sensitive** so a viewer chooses
 * before seeing it. Nothing here ever rejects. That is P70's posture —
 * "nothing is decided by a machine until an administrator says so", written for
 * identity verification, whose thresholds also ship `null` — and a photograph
 * is not a weaker case than a selfie. A rejection is a user-visible accusation
 * and stays a moderator's to make.
 *
 * ## Four independent reasons a fresh deployment sends nothing to a vendor
 *
 * `ai.enabled` is off, the `media_ai_moderation` flag is off, the prompt named
 * by `moderation.media_prompt_key` is **unregistered**, and neither threshold
 * map has a row. Any one of them is enough, and all four are the shipped state.
 *
 * This matters more here than it did for any earlier `vision()` caller, and the
 * difference is worth naming rather than leaving for somebody to notice: P84c's
 * Best Photo and profile guidance send a person **their own** photographs,
 * which they asked for advice about. This sends **everybody's uploads**,
 * including pictures of people who are not JEIGER users at all. Turning it on
 * is a data-processing decision about third parties, so it is four switches
 * rather than one, and the recorded default of every one of them is off.
 * (PRD §12 q610.)
 *
 * ## What the model is shown, and what it is never shown
 *
 * One **derived variant** — re-encoded, downscaled and EXIF-stripped —
 * never `readOriginal()`. ADR-098 argued this for `MEDIA_PIXELS` and the
 * argument is stronger here: the original of a profile photograph may carry
 * the GPS fix of somebody's home, and P85a is the path that sends other
 * people's pictures out. Nothing about an image is scrubbed (`scrubPii` reads
 * text), so what a vendor sees is settled entirely here.
 *
 * ## One call, not six
 *
 * ADR-097's rule. Six calls would cost six times as much for the same
 * grounding, and could disagree with one another about one photograph. The
 * prompt answers every detector's score and the §17 classification labels
 * together.
 *
 * ## The fail direction is the caller's, not this class's
 *
 * Anything that goes wrong — a refusal, a timeout, prose instead of JSON —
 * leaves this class returning the rules-only answer rather than throwing.
 * `MediaService.moderate` turns a *throw* into `pending`, which is right for a
 * pipeline that broke; but a model that was simply not asked is not a broken
 * pipeline, and holding every upload in a queue because no prompt is registered
 * would make a fresh deployment unusable. The distinction is: an outage of
 * something configured is `pending`, and something unconfigured is silence.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  mediaLabelsFrom,
  mediaModerationOutcome,
  moderationThresholdsActive,
  parseMediaVisionAnswer,
  type ModerationSignal,
  type ModerationThresholds,
} from '@jeiger/contracts';

import { AI_ENGINE, type AiEnginePort } from '../../../ai/ai.port.js';
import { ConfigStore } from '../../../config/config-store.service.js';
import { FlagsService } from '../../../flags/flags.service.js';
import type { ModerationOutcome, ModerationPipeline, ModerationSubject } from '../media.types.js';
import { PERCEPTUAL_MATCH_LOOKUP, type PerceptualMatchLookup } from './perceptual-match.port.js';
import { RulesOnlyModerationPass } from './rules-only.pass.js';

/** The flag an operator throws to stop sending uploads to a vendor. */
export const MEDIA_AI_MODERATION_FLAG = 'media_ai_moderation';

/** An exact perceptual match is certain; the threshold decides whether it acts. */
const STOLEN_PHOTO_SCORE = 1;

@Injectable()
export class MediaDetectorPass implements ModerationPipeline {
  readonly name = 'detectors';

  private readonly logger = new Logger(MediaDetectorPass.name);

  constructor(
    private readonly rules: RulesOnlyModerationPass,
    private readonly config: ConfigStore,
    private readonly flags: FlagsService,
    @Optional() @Inject(AI_ENGINE) private readonly ai: AiEnginePort | null = null,
    @Optional()
    @Inject(PERCEPTUAL_MATCH_LOOKUP)
    private readonly matches: PerceptualMatchLookup | null = null,
  ) {}

  async run(subject: ModerationSubject): Promise<ModerationOutcome> {
    const base = await this.rules.run(subject);
    // A rejection or a hold is already the answer; asking a model what it
    // thinks of bytes somebody already banned is money spent on a foregone
    // conclusion.
    if (base.status !== 'approved') return base;

    const [thresholds, blurThresholds] = await Promise.all([
      this.thresholds('moderation.thresholds'),
      this.thresholds('moderation.blur_thresholds'),
    ]);
    if (!moderationThresholdsActive(thresholds, blurThresholds)) return base;

    const scores: Record<string, number> = {};
    let labels: readonly string[] = [];

    // It costs one indexed read and needs no vendor, so it runs even when the
    // vision half is switched off entirely.
    const stolen = await this.isStolen(subject);

    const answer = await this.ask(subject);
    if (answer !== null) {
      Object.assign(scores, answer.scores);
      labels = mediaLabelsFrom(answer);
    }

    /*
     * The deterministic answer is written **last**, so a model cannot overrule
     * it. Nothing stops a prompt author from listing `stolen_photo` among the
     * things they ask a model to score, and a model has no way to know — it
     * cannot see the rest of the database. A guess must not replace a fact,
     * in either direction.
     */
    if (stolen) scores.stolen_photo = STOLEN_PHOTO_SCORE;
    else delete scores.stolen_photo;

    const outcome = mediaModerationOutcome(scores, thresholds, blurThresholds);
    const signals: ModerationSignal[] = [...base.signals, ...outcome.signals];

    return {
      status: outcome.status,
      signals,
      sensitive: outcome.sensitive,
      ...(labels.length === 0 ? {} : { labels }),
    };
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
    key: 'moderation.thresholds' | 'moderation.blur_thresholds',
  ): Promise<ModerationThresholds> {
    try {
      return await this.config.get(key);
    } catch {
      return {};
    }
  }

  /** The `stolen_photo` signal: this picture, under somebody else's name. */
  private async isStolen(subject: ModerationSubject): Promise<boolean> {
    if (this.matches === null || subject.perceptualHash === null) return false;
    try {
      return await this.matches.hasForeignMatch(
        subject.perceptualHash,
        subject.ownerType,
        subject.ownerId,
      );
    } catch (error) {
      // A lookup that failed is not a match. Failing the other way would
      // accuse somebody because a database was busy.
      this.logger.warn(`The perceptual match lookup failed: ${describe(error)}`);
      return false;
    }
  }

  /**
   * Ask the vision prompt, bounded twice, and answer `null` for every way that
   * can fail.
   *
   * `options.timeoutMs` is what abandons the vendor call; the outer race bounds
   * the four gates above it inside `AiService`. P84c's `bounded()` idiom, and
   * the reason both are needed is that a `Promise.race` alone answers the
   * caller and leaves the call running and billed for.
   */
  private async ask(subject: ModerationSubject) {
    if (this.ai === null) return null;
    if (subject.kind === 'audio') return null;

    /*
     * The flag is asked with an **empty context**, and that is a real
     * constraint rather than an oversight.
     *
     * There is no account here — the platform is moderating an upload, not a
     * person spending an allowance — and no request country: an upload's
     * country is the uploader's, which would make the same photograph judged
     * differently depending on where it was posted from. So a `rollout`
     * percentage or a `countries` targeting on this flag **never matches**,
     * because ADR-015's rule is that a dimension the context cannot answer does
     * not match. `enabled` is the only state that turns it on, which is the
     * honest shape for a switch that governs whether a vendor sees uploads at
     * all. An unreachable flag service resolves it off.
     */
    const [enabled, on] = await Promise.all([
      this.ai.isEnabled(),
      this.flags.isOn(MEDIA_AI_MODERATION_FLAG, {}).catch(() => false),
    ]);
    if (!enabled || !on) return null;

    const [promptKey, timeoutMs, image] = await Promise.all([
      this.config.get('moderation.media_prompt_key'),
      this.config.get('moderation.media_timeout_ms'),
      this.config.get('moderation.media_vision_image'),
    ]);

    const pixels = await subject.readVariant(image.maxWidth);
    // No variant is not a failure: an audio item has no pixels, and a video
    // whose poster has not been produced yet is moderated again after
    // transcode.
    if (pixels === null) return null;
    if (pixels.data.byteLength > image.maxBytes) {
      this.logger.warn(
        `Media ${subject.mediaId}: the ${String(pixels.width)}px variant is over moderation.media_vision_image.maxBytes; no detector ran.`,
      );
      return null;
    }

    const text = await this.bounded(
      (engine) =>
        engine.vision(
          promptKey,
          // The prompt is told nothing about who uploaded this. A detector that
          // could see the account would end up deciding from it.
          { kind: subject.kind, mimeType: pixels.mimeType },
          [{ data: pixels.data, mimeType: pixels.mimeType }],
          // No account: this is the platform moderating an upload, not a person
          // spending an allowance. `feature_key` on the row is null for the
          // same reason (q543) — `can()` would refuse every call at `plan`.
          {},
          { timeoutMs },
        ),
      timeoutMs,
    );
    if (text === null) return null;

    const answer = parseMediaVisionAnswer(text);
    if (answer === null) {
      // Logged without the answer: a model that returns prose about somebody's
      // photograph must not put that prose in the logs.
      this.logger.warn(`Media ${subject.mediaId}: the detector answer was not the expected shape.`);
    }
    return answer;
  }

  private async bounded(
    call: (engine: AiEnginePort) => Promise<{ text: string }>,
    timeoutMs: number,
  ): Promise<string | null> {
    if (this.ai === null) return null;
    let timer: NodeJS.Timeout | undefined;
    const bound = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), timeoutMs);
    });
    const running = call(this.ai);
    running.catch(() => undefined);
    try {
      return await Promise.race([running.then((answer) => answer.text).catch(() => null), bound]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
