/**
 * What a model says about a survey — feature map §16 row 8's "AI
 * sentiment/summary" (P85d · `REV-3`; ADR-102 §5).
 *
 * Two questions and two prompts: **one comment, labelled** (positive, neutral
 * or negative) and **a venue's recent comments, summarised** in a paragraph a
 * manager reads.
 *
 * ## Four independent switches, three of which ship closed
 *
 * The `guest_survey` flag ships `disabled`, and both
 * `survey.sentiment_prompt_key` and `survey.summary_prompt_key` name prompts
 * **nobody has written**. `ai.enabled` is the fourth and defaults to `true` —
 * P85b's correction, which is worth repeating rather than glossing: it is a
 * kill switch, and one whose default is "killed" is one nobody exercises until
 * the day they need it. On a fresh deployment nothing is composed and nothing
 * leaves.
 *
 * This is q610's and q616's family and one step milder than either. A survey
 * comment is written **by a guest, for the restaurant, in answer to a question
 * the platform asked** — the one case in this family where the author knows
 * their words are being collected and read. What they are not told is that a
 * model may read them too, which is why the switches ship closed and PRD §12
 * q625 records the question.
 *
 * ## What the model is told, and what it is never told
 *
 * The words and the numbers. No guest name, no number, no account id, no
 * booking code, no reservation id — a sentiment label does not need to know
 * whose evening it was, and a summary that could name a guest would be a
 * dossier rather than a digest. The engine's scrubber runs over the rendered
 * text in the usual way and its counts are recorded by `AiService`.
 *
 * ## Everything that can go wrong records nothing
 *
 * A refusal, a timeout, prose instead of JSON, an unregistered key: the comment
 * stays unlabelled and the dashboard counts it `unscored`, which is a fact a
 * reader can act on. A summary is refused **whole** if it quotes words no guest
 * wrote (`acceptSurveySummary`) — the P85b evidence rule, and the one failure
 * mode that would otherwise put invented quotations in front of a manager.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  MAX_SURVEY_SUMMARY_LENGTH,
  acceptSurveySummary,
  parseSurveySentiment,
  type GuestSurveyFigures,
  type SurveySentimentReading,
} from '@jeiger/contracts';

import { AI_ENGINE, type AiEnginePort, type AiRunResult } from '../../ai/ai.port.js';
import { ConfigStore } from '../../config/config-store.service.js';

/** How many comments one summary is built from — the newest first. */
const SUMMARY_MAX_COMMENTS = 40;

export interface SurveySummaryReading {
  readonly summary: string;
  readonly promptKey: string;
  readonly promptVersion: number;
}

@Injectable()
export class SurveyAnalyser {
  private readonly logger = new Logger(SurveyAnalyser.name);

  constructor(
    private readonly config: ConfigStore,
    @Optional() @Inject(AI_ENGINE) private readonly ai: AiEnginePort | null = null,
  ) {}

  /**
   * Label one comment.
   *
   * `null` for every way this can be off and every way it can fail; a caller
   * cannot tell them apart and must not try, because both mean the same thing
   * to the column that records the answer.
   */
  async sentimentOf(comment: string): Promise<SurveySentimentReading | null> {
    const trimmed = comment.trim();
    if (trimmed.length === 0) return null;
    const [promptKey, timeoutMs] = await Promise.all([
      this.config.get('survey.sentiment_prompt_key'),
      this.config.get('survey.ai_timeout_ms'),
    ]);
    const result = await this.ask(promptKey, { comment: trimmed }, timeoutMs);
    if (result === null) return null;
    const reading = parseSurveySentiment(result.text);
    if (reading === null) {
      /*
       * Logged without the answer. A model that returns prose about somebody's
       * evening must not put that prose in the logs — the point of the pipeline
       * is that the words go to one vendor and no further.
       */
      this.logger.warn('A survey sentiment answer was not the expected shape; nothing recorded.');
    }
    return reading;
  }

  /**
   * Write the venue's paragraph, or answer `null`.
   *
   * The figures go in as numbers and the comments as words; nothing identifies
   * anybody. The newest `SUMMARY_MAX_COMMENTS` are used so the cost of one call
   * does not grow with a venue's popularity — a summary of two hundred comments
   * is a summary of the forty most recent ones plus a bigger bill.
   */
  async summaryOf(
    figures: GuestSurveyFigures,
    comments: readonly string[],
  ): Promise<SurveySummaryReading | null> {
    const used = comments
      .map((comment) => comment.trim())
      .filter((comment) => comment.length > 0)
      .slice(0, SUMMARY_MAX_COMMENTS);
    if (used.length === 0) return null;

    const [promptKey, timeoutMs] = await Promise.all([
      this.config.get('survey.summary_prompt_key'),
      this.config.get('survey.ai_timeout_ms'),
    ]);
    const result = await this.ask(
      promptKey,
      {
        responses: String(figures.responses),
        averages: figures.aspects
          .map(
            (aspect) =>
              `${aspect.aspect}: ${aspect.average === null ? '—' : String(aspect.average)}`,
          )
          .join(', '),
        nps: figures.nps.score === null ? '—' : String(figures.nps.score),
        maxWords: String(Math.floor(MAX_SURVEY_SUMMARY_LENGTH / 8)),
        comments: used.map((comment, index) => `${String(index + 1)}. ${comment}`).join('\n'),
      },
      timeoutMs,
    );
    if (result === null) return null;

    const summary = acceptSurveySummary(result.text, used);
    if (summary === null) {
      this.logger.warn(
        'A survey summary quoted words no guest wrote, or was empty or over length; nothing recorded.',
      );
      return null;
    }
    return { summary, promptKey: result.promptKey, promptVersion: result.promptVersion };
  }

  /**
   * One bounded call, with **no account in the context**.
   *
   * The platform is describing its own collected answers, not spending
   * somebody's allowance — so the prompt row's `feature_key` is `null` for
   * q543's reason (a key here would refuse every call at `plan`), and there is
   * nothing in the context a region rule could resolve against that is not
   * already the flag's job.
   *
   * `options.timeoutMs` is what abandons the vendor call; the outer race bounds
   * the gates above it inside `AiService`. Both are needed — P84c's idiom.
   */
  private async ask(
    promptKey: string,
    variables: Readonly<Record<string, string>>,
    timeoutMs: number,
  ): Promise<AiRunResult | null> {
    const engine = this.ai;
    if (engine === null) return null;
    try {
      if (!(await engine.isEnabled())) return null;
    } catch {
      return null;
    }
    let timer: NodeJS.Timeout | undefined;
    const bound = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), timeoutMs);
    });
    const running = engine.run(promptKey, variables, {}, { timeoutMs });
    running.catch(() => undefined);
    try {
      return await Promise.race([running.catch(() => null), bound]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }
}
