/**
 * The waitlist's wait estimate — feature map §22 "AI estimated wait", with the
 * "AI wait model" in the Super Admin column (P81 · `RST-1`; ADR-089 §7).
 *
 * **A model first, the heuristic always.** At join (remote or kiosk) the
 * prompt named by `waitlist.estimate_prompt_key` runs through `AI_ENGINE` —
 * which owns the vendor, the prompt row, the guardrails, `can()` and the cost
 * — bounded by `waitlist.estimate_timeout_ms`, because joining is a
 * synchronous route (the P71 rule). Anything short of `{"minutes": n}` within
 * the heuristic's ceiling — AI off, no such prompt, a refusal, a timeout,
 * prose — is answered by `heuristicWaitMinutes`, and the answer says which
 * (`source`).
 *
 * **Only numbers leave the platform**: the party size, the parties ahead, the
 * recent pace and the heuristic's own answer. No name, no number, no note.
 * The public summary and every live read use the heuristic alone — a model
 * call per page view would be a cost nobody decided.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  heuristicWaitMinutes,
  measuredMinutesPerParty,
  parseAiWaitEstimate,
  type WaitEstimateSource,
} from '@jeiger/contracts';

import { AI_ENGINE, type AiCallContext, type AiEnginePort } from '../../ai/ai.port.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { RestaurantStore } from '../restaurant.store.js';

const MS_PER_MINUTE = 60_000;

export interface WaitEstimate {
  readonly minutes: number;
  readonly source: WaitEstimateSource;
}

export interface EstimateOptions {
  readonly allowModel: boolean;
  readonly context?: AiCallContext;
}

@Injectable()
export class WaitEstimator {
  private readonly logger = new Logger(WaitEstimator.name);

  constructor(
    private readonly store: RestaurantStore,
    private readonly config: ConfigStore,
    @Inject(AI_ENGINE) private readonly ai: AiEnginePort,
  ) {}

  async estimate(
    businessId: string,
    partySize: number,
    partiesAhead: number,
    options: EstimateOptions,
    now = new Date(),
  ): Promise<WaitEstimate> {
    const rules = await this.config.get('waitlist.estimate_rules');
    const recentSeatings = await this.store.seatingsSince(
      businessId,
      new Date(now.getTime() - rules.lookbackMinutes * MS_PER_MINUTE),
    );
    const heuristic = heuristicWaitMinutes({ partiesAhead, recentSeatings, now, rules });
    if (!options.allowModel) return { minutes: heuristic, source: 'heuristic' };

    const fromModel = await this.fromModel(
      {
        partySize: String(partySize),
        partiesAhead: String(partiesAhead),
        recentSeatings: String(recentSeatings.length),
        minutesPerParty: String(
          Math.round(measuredMinutesPerParty({ recentSeatings, now, rules })),
        ),
        heuristicMinutes: String(heuristic),
        maxMinutes: String(rules.maxMinutes),
      },
      rules.maxMinutes,
      options.context ?? {},
    );
    return fromModel === null
      ? { minutes: heuristic, source: 'heuristic' }
      : { minutes: fromModel, source: 'ai' };
  }

  /**
   * The heuristic for a whole line from one read of the venue's pace — what a
   * list or a live status uses, so a page of parties costs one query.
   */
  async heuristicFor(businessId: string, now = new Date()): Promise<(ahead: number) => number> {
    const rules = await this.config.get('waitlist.estimate_rules');
    const recentSeatings = await this.store.seatingsSince(
      businessId,
      new Date(now.getTime() - rules.lookbackMinutes * MS_PER_MINUTE),
    );
    return (partiesAhead) => heuristicWaitMinutes({ partiesAhead, recentSeatings, now, rules });
  }

  /** The model's minutes, or null when it could not be asked or did not answer usably. */
  private async fromModel(
    variables: Record<string, string>,
    maxMinutes: number,
    context: AiCallContext,
  ): Promise<number | null> {
    try {
      if (!(await this.ai.isEnabled())) return null;
      const [promptKey, timeoutMs] = await Promise.all([
        this.config.get('waitlist.estimate_prompt_key'),
        this.config.get('waitlist.estimate_timeout_ms'),
      ]);
      const run = this.ai.run(promptKey, variables, context);
      // A late answer is still recorded by the engine; it is just not waited for,
      // and a late refusal must not surface as an unhandled rejection.
      run.catch(() => undefined);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs);
      });
      const result = await Promise.race([run, timeout]).finally(() => clearTimeout(timer));
      if (result === null) return null;
      return parseAiWaitEstimate(result.text, maxMinutes);
    } catch (error) {
      this.logger.debug?.(
        `wait estimate fell back to the heuristic: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
      return null;
    }
  }
}
