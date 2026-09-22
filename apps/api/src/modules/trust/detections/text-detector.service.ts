/**
 * The five text detectors, as one model call — `TS-3` (P85b · TASK-085b;
 * ADR-100; feature map §31 row 4).
 *
 * Spam, scam/financial solicitation, hate/harassment, fake profiles and fake
 * reviews are five questions about one piece of text, so they are **one
 * prompt** — ADR-097's rule, and ADR-099's reason: five calls would cost five
 * times as much for the same words and could disagree with one another about
 * one submission.
 *
 * ## Four independent switches, and three of them ship closed
 *
 * The `trust_detectors` flag ships `disabled`, the prompt named by
 * `trust.detector_prompt_key` is **unregistered**, and neither threshold map
 * has a row for a detector this subject allows. Any one of the three is enough,
 * and all three are the shipped state — the threshold check short-circuits
 * first, so on a fresh deployment no text is composed, let alone sent.
 *
 * **`ai.enabled` is the fourth and it defaults to `true`**, which is worth
 * stating rather than glossing: it is a *kill switch* (feature map §33's
 * "disable AI globally"), and ADR-034's argument is that one whose default is
 * "killed" is one nobody exercises until the day they need it. It is inert on a
 * fresh install because `ai.providers` has no value — but it is not an
 * off-switch that ships off, and a reader counting four closed doors would be
 * counting one that is open.
 *
 * P85a made this argument about photographs; it is at least as strong here.
 * What a detector reads is **what somebody wrote about somebody else** — a
 * review of a restaurant, a bio, the description of a group — and a deployment
 * turning it on is making a data-processing decision about people who wrote
 * those words for JEIGER and not for a vendor.
 *
 * ## What the model is told, and what it is never told
 *
 * The fields and nothing else. No account id, no display name beside the text,
 * no history, no prior findings. A detector that could see the author would end
 * up deciding from them, and `fake_profile` is exactly the detector where that
 * would be indistinguishable from a rule about which kinds of people look fake.
 *
 * The text **is** scrubbed, unlike an image: `AiService` applies the prompt
 * row's `guardrails_json.scrubPii`, and the prompt author decides what that
 * removes. ADR-034's note applies — redacting an address out of "does this
 * look like a scam" destroys the signal — so the honest default is a prompt
 * that scrubs nothing and an operator who knows they chose that.
 *
 * ## Everything that can go wrong answers `null`
 *
 * A refusal, a timeout, prose instead of JSON, an unregistered key: `null`,
 * which the pass turns into "no findings". A submission is never refused,
 * delayed or held because a detector was unwell — `PolicyScanService`'s posture
 * in its own words, and the reason the scan is advisory in the first place.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  detectorsFor,
  parseTrustDetectorAnswer,
  type CaseEntityType,
  type TrustDetectorAnswer,
} from '@jeiger/contracts';

import { AI_ENGINE, type AiEnginePort } from '../../ai/ai.port.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { FlagsService } from '../../flags/flags.service.js';

/** The flag an operator throws to stop sending what people wrote to a vendor. */
export const TRUST_DETECTORS_FLAG = 'trust_detectors';

/** What the detector answered, with the version of the prompt that answered. */
export interface TextDetectorReading {
  readonly answer: TrustDetectorAnswer;
  readonly promptKey: string;
  readonly promptVersion: number;
}

export interface TextDetectorSubject {
  readonly surface: string;
  readonly fields: Readonly<Record<string, string | null | undefined>>;
  readonly entityType: CaseEntityType | null;
  /** Where the *rules* resolve — `PolicyScanPort.scan`'s `context`, narrowed. */
  readonly country: string | undefined;
}

@Injectable()
export class TextDetectorService {
  private readonly logger = new Logger(TextDetectorService.name);

  constructor(
    private readonly config: ConfigStore,
    private readonly flags: FlagsService,
    @Optional() @Inject(AI_ENGINE) private readonly ai: AiEnginePort | null = null,
  ) {}

  /**
   * Ask the detector prompt about one submission.
   *
   * `null` for every way this can fail, and for every way it can be switched
   * off. A caller cannot tell the two apart and must not try: both mean "no
   * detector said anything", and a caller that treated "off" differently from
   * "broken" would be a caller with a policy of its own.
   */
  async read(subject: TextDetectorSubject): Promise<TextDetectorReading | null> {
    if (this.ai === null) return null;

    const detectors = detectorsFor(subject.entityType);
    if (detectors.length === 0) return null;

    const text = this.render(subject.fields);
    if (text === null) return null;

    /*
     * The flag carries the request's country and **no account**.
     *
     * There is an account behind most of these submissions, but sending it
     * would let a `rollout` percentage decide that the same sentence is judged
     * for one person and not another — which is not a rollout of a capability,
     * it is two different safety policies inside one deployment. A country is
     * different: whether a vendor may see what people wrote genuinely does
     * vary by jurisdiction, so `countries` targeting works and a request whose
     * country the edge did not supply resolves the flag **off** (ADR-015's
     * rule, and P70's q411 precedent).
     */
    const [enabled, on] = await Promise.all([
      this.ai.isEnabled().catch(() => false),
      this.flags
        .isOn(
          TRUST_DETECTORS_FLAG,
          subject.country === undefined ? {} : { country: subject.country },
        )
        .catch(() => false),
    ]);
    if (!enabled || !on) return null;

    const [promptKey, timeoutMs, maxChars] = await Promise.all([
      this.config.get('trust.detector_prompt_key'),
      this.config.get('trust.detector_timeout_ms'),
      this.config.get('trust.detector_max_chars'),
    ]);

    const bounded = this.bound(text, maxChars, subject.surface);

    const result = await this.bounded(
      (engine) =>
        engine.run(
          promptKey,
          {
            surface: subject.surface,
            kind: subject.entityType ?? 'submission',
            detectors: detectors.join(', '),
            text: bounded,
          },
          /*
           * No account. The platform is judging a submission, not spending
           * somebody's allowance — so the prompt row's `feature_key` is null
           * for q543's reason (a key here would refuse every call at `plan`),
           * and there is nothing in the context a region rule could resolve
           * against that is not already the flag's job.
           */
          {},
          { timeoutMs },
        ),
      timeoutMs,
    );
    if (result === null) return null;

    const answer = parseTrustDetectorAnswer(result.text);
    if (answer === null) {
      /*
       * Logged without the answer. A model that returns prose about somebody's
       * review must not put that prose in the logs — the whole point of this
       * pipeline is that the text goes to one vendor and no further.
       */
      this.logger.warn(
        `The ${subject.surface} detector answer was not the expected shape; no findings.`,
      );
      return null;
    }

    return { answer, promptKey: result.promptKey, promptVersion: result.promptVersion };
  }

  /**
   * The submission as the prompt sees it: one labelled line per field.
   *
   * Labelled so the model can quote a field back and `locateEvidence` can find
   * it again in the original.
   */
  private render(fields: Readonly<Record<string, string | null | undefined>>): string | null {
    const parts: string[] = [];
    for (const [field, value] of Object.entries(fields)) {
      if (typeof value !== 'string' || value.trim().length === 0) continue;
      parts.push(`${field}: ${value.trim()}`);
    }
    if (parts.length === 0) return null;
    return parts.join('\n');
  }

  /**
   * Apply `trust.detector_max_chars` to the whole submission.
   *
   * **In total** rather than per field, so one long field cannot make a call
   * cost what a hundred should. The truncation is logged, because a detector
   * silently reading half a review is worse than one that did not run.
   */
  private bound(text: string, max: number, surface: string): string {
    if (text.length <= max) return text;
    this.logger.warn(
      `A ${surface} submission was truncated to trust.detector_max_chars (${String(max)}) before the detectors saw it.`,
    );
    return text.slice(0, max);
  }

  /**
   * `options.timeoutMs` is what abandons the vendor call; the outer race bounds
   * the four gates above it inside `AiService`. P84c's `bounded()` idiom, and
   * both are needed because a `Promise.race` alone answers the caller and
   * leaves the call running and being billed for.
   */
  private async bounded(
    call: (engine: AiEnginePort) => Promise<{
      text: string;
      promptKey: string;
      promptVersion: number;
    }>,
    timeoutMs: number,
  ): Promise<{ text: string; promptKey: string; promptVersion: number } | null> {
    if (this.ai === null) return null;
    let timer: NodeJS.Timeout | undefined;
    const bound = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), timeoutMs);
    });
    const running = call(this.ai);
    running.catch(() => undefined);
    try {
      return await Promise.race([running.catch(() => null), bound]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }
}
