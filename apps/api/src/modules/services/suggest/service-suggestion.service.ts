/**
 * Feature map §21 row 1's "AI … service suggestion" and "classifier" (P80 ·
 * `SVC-1`): which category does "my boiler is leaking" belong under?
 *
 * **A model first, the taxonomy always.** The model runs the prompt named by
 * `services.suggest_prompt_key` through `AI_ENGINE` — which owns the vendor, the
 * prompt row, the guardrails, `can()` and the cost — bounded by
 * `services.suggest_timeout_ms`, because this is a synchronous route and
 * `ai.timeout_ms` is a generation bound (the P71 rule). Anything short of a
 * parseable answer naming offered ids — AI off, no such prompt, a refusal, a
 * timeout, prose — falls back to `suggestCategoriesByText` over the categories'
 * names and synonyms, and the response says which answered (`aiAvailable`).
 *
 * **Only categories a project could be filed under are offered**: active
 * business categories that `TAX-4`'s rule leaves open to Request a Quote. A
 * suggestion the consumer could not then submit would be worse than none.
 *
 * Photo recognition is not here: `AI_ENGINE` has no vision method yet (P85
 * adds detectors), so a project's photos are not read by a model (PRD §12
 * q526). The description is sent to a vendor only when an administrator has
 * written the prompt; with none, nothing leaves the platform.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  parseAiServiceSuggestions,
  suggestCategoriesByText,
  type ServiceSuggestions,
} from '@jeiger/contracts';

import { AI_ENGINE, type AiCallContext, type AiEnginePort } from '../../ai/ai.port.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { ModeEligibilityRegistry } from '../../entitlement/mode/mode-eligibility.registry.js';
import { CategoryService } from '../../taxonomy/categories/category.service.js';

const LIMIT = 5;

@Injectable()
export class ServiceSuggestionService {
  private readonly logger = new Logger(ServiceSuggestionService.name);

  constructor(
    @Inject(AI_ENGINE) private readonly ai: AiEnginePort,
    private readonly categories: CategoryService,
    private readonly modes: ModeEligibilityRegistry,
    private readonly config: ConfigStore,
  ) {}

  async suggest(description: string, context: AiCallContext): Promise<ServiceSuggestions> {
    const offered = await this.offerable(context.userId);
    if (offered.length === 0) return { suggestions: [], aiAvailable: false };
    const names = new Map(offered.map((category) => [category.id, category.name]));

    const fromModel = await this.fromModel(description, offered, context);
    if (fromModel !== null && fromModel.length > 0) {
      return {
        suggestions: fromModel.map((row) => ({
          categoryId: row.categoryId,
          name: names.get(row.categoryId) ?? '',
          confidence: row.confidence,
          source: 'ai' as const,
        })),
        aiAvailable: true,
      };
    }
    return {
      suggestions: suggestCategoriesByText(description, offered, LIMIT).map((row) => ({
        categoryId: row.categoryId,
        name: names.get(row.categoryId) ?? '',
        confidence: row.confidence,
        source: 'taxonomy' as const,
      })),
      aiAvailable: fromModel !== null,
    };
  }

  /** Active business categories open to Request a Quote. */
  private async offerable(userId: string | undefined) {
    const active = await this.categories.list({ kind: 'business', status: 'active' });
    const eligible = await Promise.all(
      active.map(async (category) => {
        const decision = await this.modes
          .eligible('raq', { userId, categoryIds: [category.id] })
          .catch(() => ({ eligible: false }));
        return decision.eligible;
      }),
    );
    return active.filter((_, index) => eligible[index]);
  }

  /** The model's answer, `[]` when it answered nothing usable, `null` when it could not be asked. */
  private async fromModel(
    description: string,
    offered: readonly { id: string; name: string }[],
    context: AiCallContext,
  ): Promise<{ categoryId: string; confidence: number }[] | null> {
    try {
      if (!(await this.ai.isEnabled())) return null;
      const [promptKey, timeoutMs] = await Promise.all([
        this.config.get('services.suggest_prompt_key'),
        this.config.get('services.suggest_timeout_ms'),
      ]);
      const run = this.ai.run(
        promptKey,
        {
          description,
          categories: JSON.stringify(
            offered.map((category) => ({ id: category.id, name: category.name })),
          ),
        },
        context,
      );
      // A late answer is still recorded by the engine; it is just not waited for,
      // and a late refusal must not surface as an unhandled rejection.
      run.catch(() => undefined);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs);
      });
      const result = await Promise.race([run, timeout]).finally(() => clearTimeout(timer));
      if (result === null) return null;
      return parseAiServiceSuggestions(
        result.text,
        new Set(offered.map((category) => category.id)),
        LIMIT,
      );
    } catch (error) {
      this.logger.debug?.(
        `service suggestion fell back to the taxonomy: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
      return null;
    }
  }
}
