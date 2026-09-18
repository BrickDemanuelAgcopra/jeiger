/**
 * Review Before You Send — "harmful-message ML: warn / require edit / block"
 * (`SOC-2`; feature map §19, and §15's Notes "Review-Before-Send"; P71 ·
 * TASK-071, ADR-079).
 *
 * One question, asked **before anything is written** (the prompt's "runs
 * before persist"): what does the safety model make of this text, and what do
 * the thresholds say that means? Both the chat send path and the dating Note
 * hook ask it, so a message and a Note can never be judged by two rules.
 *
 * ## The order, and where each "no model call" comes from
 *
 * 1. **`review_before_send` off** → `allow`, nothing asked. Seeded off.
 * 2. **No threshold set** (`messaging.review_rules`, region-scoped) → `allow`,
 *    nothing asked. The thresholds ship `null` (PRD §12 q420), so a fresh
 *    deployment sends no private text to any vendor even with the flag on.
 * 3. **The model**: `AI_ENGINE.run(messaging.review_prompt_key, { text })`,
 *    raced against `timeoutMs` — a chat send is a synchronous request and
 *    `ai.timeout_ms` is a generation bound, not a chat one.
 * 4. **The decision**: `reviewOutcome(score, rules)` in contracts.
 *
 * ## When the model cannot answer
 *
 * No provider, no prompt row, a refusal (quota, `ai.enabled` off), a timeout,
 * or an answer that is not `{"score": 0..1}`: all four are "unavailable", and
 * `rules.onUnavailable` decides — `allow` as shipped, because a vendor outage
 * must not become a messaging outage, and the recipient's own block and report
 * still stand behind every message. An administrator who wants the other
 * direction writes one config row. The failure is logged; the text never is.
 *
 * ## What is logged
 *
 * The outcome, the score, the prompt version and the reason for an
 * unavailable answer. Never the text, never a label list: "why was this
 * message refused?" is answerable from the sender's own screen, and a log of
 * refused sentences is a second copy of private correspondence.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  parseModelReviewAnswer,
  reviewOutcome,
  reviewRulesActive,
  type MessageReviewRules,
  type ReviewOutcome,
} from '@jeiger/contracts';

import { AI_ENGINE, type AiCallContext, type AiEnginePort } from '../../../ai/ai.port.js';
import { ConfigStore } from '../../../config/config-store.service.js';
import { FlagsService } from '../../../flags/flags.service.js';

export interface MessageReviewInput {
  readonly text: string;
  readonly senderId: string;
  /** The request's country, from the edge — the region the rules resolve at. */
  readonly country?: string | undefined;
  readonly audience?: 'consumer' | 'business' | 'organizer' | undefined;
  /** For the log line only: `chat` or `note`. */
  readonly surface: 'chat' | 'note';
}

export interface MessageReviewVerdict {
  readonly outcome: ReviewOutcome;
  /** Why the model was not asked, or could not answer; `null` when it answered. */
  readonly skipped: 'flag_off' | 'no_thresholds' | 'empty' | 'unavailable' | null;
  /** The model's score, when it gave one. Never returned to a client. */
  readonly score: number | null;
}

/** A timer that loses to the model rather than a model that loses to the timer. */
class ReviewTimeoutError extends Error {
  constructor(ms: number) {
    super(`the safety model did not answer within ${String(ms)} ms`);
    this.name = 'ReviewTimeoutError';
  }
}

@Injectable()
export class MessageReviewService {
  private readonly logger = new Logger(MessageReviewService.name);

  constructor(
    @Inject(AI_ENGINE) private readonly ai: AiEnginePort,
    private readonly config: ConfigStore,
    private readonly flags: FlagsService,
  ) {}

  async review(input: MessageReviewInput): Promise<MessageReviewVerdict> {
    const text = input.text.trim();
    if (text.length === 0) return { outcome: 'allow', skipped: 'empty', score: null };

    const on = await this.flags.isOn('review_before_send', {
      userId: input.senderId,
      ...(input.audience === undefined ? {} : { userType: input.audience }),
      ...(input.country === undefined ? {} : { country: input.country }),
    });
    if (!on) return { outcome: 'allow', skipped: 'flag_off', score: null };

    const configContext = input.country === undefined ? {} : { region: input.country };
    const rules = await this.config.get('messaging.review_rules', configContext);
    if (!reviewRulesActive(rules))
      return { outcome: 'allow', skipped: 'no_thresholds', score: null };

    const promptKey = await this.config.get('messaging.review_prompt_key');
    const context: AiCallContext = {
      userId: input.senderId,
      ...(input.audience === undefined ? {} : { audience: input.audience }),
      ...(input.country === undefined ? {} : { country: input.country }),
    };

    let score: number;
    try {
      const answer = await withTimeout(this.ai.run(promptKey, { text }, context), rules.timeoutMs);
      const parsed = parseModelReviewAnswer(answer.text);
      if (parsed === null) {
        return this.unavailable(rules, input, 'the model answered something that is not a score');
      }
      score = parsed.score;
    } catch (error) {
      return this.unavailable(rules, input, reasonOf(error));
    }

    const outcome = reviewOutcome(score, rules);
    if (outcome !== 'allow') {
      this.logger.log(`review (${input.surface}): ${outcome} at score ${score.toFixed(3)}`);
    }
    return { outcome, skipped: null, score };
  }

  private unavailable(
    rules: MessageReviewRules,
    input: MessageReviewInput,
    reason: string,
  ): MessageReviewVerdict {
    const outcome: ReviewOutcome = rules.onUnavailable === 'block' ? 'block' : 'allow';
    this.logger.warn(
      `review (${input.surface}) unavailable — ${reason}; ${
        outcome === 'block' ? 'refusing' : 'sending unreviewed'
      } (messaging.review_rules.onUnavailable)`,
    );
    return { outcome, skipped: 'unavailable', score: null };
  }
}

async function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new ReviewTimeoutError(ms));
    }, ms);
  });
  try {
    return await Promise.race([work, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/** A refusal's reason code or an error's name — never its message, which may quote input. */
function reasonOf(error: unknown): string {
  if (error instanceof ReviewTimeoutError) return error.message;
  if (error instanceof Error) {
    const reason = (error as { reason?: unknown }).reason;
    return typeof reason === 'string' ? `${error.name} (${reason})` : error.name;
  }
  return 'unknown error';
}
