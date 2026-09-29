/**
 * `modules/ai` — the provider abstraction, the prompt registry, the guardrails,
 * the kill switch and the usage/cost accounting (PDD §4 `ai`, `AI-1`, feature
 * map §33).
 *
 * **This module ships no product feature and nothing calls it yet.** That is
 * the point of P27: four later prompts are blocked on the seam — semantic
 * search (P83) wants `embed`, event and gift generation (P84) wants `run`, the
 * media and safety detectors (P85) want vision, and the AI receptionist (P99)
 * wants speech — and PDD §11 already says embeddings are "generated through the
 * `ai` module provider abstraction". None of them may read `ai_prompts`, call a
 * vendor SDK or write `ai_usage_daily`, so the question is a port.
 *
 * ## One export, and it is a symbol
 *
 * `AI_ENGINE`. Not `AiService`, not `ProviderRegistry`, not a store — exactly
 * as `FEE_ENGINE`, `LEDGER` and `RESTRICTIONS` are. A consumer asks "run this
 * prompt for this person" and gets an answer or a typed refusal; it never
 * learns which vendor answered, what the prompt said, or what it cost.
 *
 * `@Global()` for the `RESTRICTIONS` reason: P83–P85 and P99 live in four
 * different modules and every one of them would otherwise have to import this
 * one.
 *
 * ## A fresh deployment refuses every call, deliberately
 *
 * `ai_prompts` ships empty, and `ai.providers`, `ai.models` and
 * `ai.model_pricing` have no catalogued default. So `AiService.run` refuses at
 * `unknown_prompt` or `no_provider` before any vendor is reached — which is
 * what makes `ai.enabled` defaulting to **true** safe. A kill switch whose
 * default is "killed" is one nobody tests until the day they need it.
 *
 * ## The adapters are a multi-provider array, not three injections
 *
 * `AI_PROVIDER_ADAPTERS` is bound to an array and `ProviderRegistry` indexes it
 * by name. A fourth vendor is a file and one line here; nothing else in the
 * module mentions a vendor by name. An adapter whose credential is not deployed
 * stays in the array and answers `isConfigured()` false, so the console can say
 * "no key" rather than "no such thing" — the `oauth.providers` rule.
 *
 * ## No `forRoot()`, and no processors
 *
 * There is no background work. Cost is accumulated by the call that incurred
 * it, not by a nightly job, and `ai.usage_retention_days` is enforced by the
 * existing retention sweep rather than by a scheduler of this module's own. So
 * both composition roots import the module the same way — and `api-worker`
 * importing it is what stops `ai_usage_daily` surviving an erasure, because
 * `DataRightsRegistry` is built from whatever the *process* instantiated.
 */

import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { AdminAiController } from './admin-ai.controller.js';
import { AiDataRightsContributor } from './ai-data-rights.contributor.js';
import { AI_ENGINE } from './ai.port.js';
import { AiService } from './ai.service.js';
import { AiPromptRow, AiUsageDailyRow } from './entities/ai.entity.js';
import { GuardrailsService } from './guardrails/guardrails.service.js';
import { AdminPromptsController } from './prompts/admin-prompts.controller.js';
import { PromptService } from './prompts/prompt.service.js';
import { PromptStore } from './prompts/prompt.store.js';
import { AI_PROVIDER_ADAPTERS, type AiProviderAdapter } from './providers/ai-provider.port.js';
import { AnthropicAdapter } from './providers/anthropic.adapter.js';
import { GoogleAdapter } from './providers/google.adapter.js';
import { OpenAiAdapter } from './providers/openai.adapter.js';
import { ProviderRegistry } from './providers/provider-registry.service.js';
import { UsageReportService } from './usage/usage-report.service.js';
import { UsageService } from './usage/usage.service.js';
import { UsageStore } from './usage/usage.store.js';
import { AiAnalyticsSource } from './analytics/ai-analytics.source.js';
import { ReceptionistSkillRegistry } from './receptionist/receptionist-skill.registry.js';

@Global()
@Module({
  imports: [TypeOrmModule.forFeature([AiPromptRow, AiUsageDailyRow])],
  controllers: [AdminAiController, AdminPromptsController],
  providers: [
    // P89 · `ANA-1`: this module's daily figures, registered with `AnalyticsSourceRegistry`.
    AiAnalyticsSource,
    // Stores.
    PromptStore,
    UsageStore,

    // Adapters, and the array the registry indexes.
    OpenAiAdapter,
    AnthropicAdapter,
    GoogleAdapter,
    {
      provide: AI_PROVIDER_ADAPTERS,
      inject: [OpenAiAdapter, AnthropicAdapter, GoogleAdapter],
      useFactory: (
        openai: AiProviderAdapter,
        anthropic: AiProviderAdapter,
        google: AiProviderAdapter,
      ): readonly AiProviderAdapter[] => [openai, anthropic, google],
    },

    // Services.
    ProviderRegistry,
    GuardrailsService,
    UsageService,
    UsageReportService,
    PromptService,
    AiService,

    // Registered into `DataRightsRegistry` in its own `onModuleInit`, and
    // injected by nothing — the pattern's point.
    AiDataRightsContributor,

    { provide: AI_ENGINE, useExisting: AiService },

    // P99a · `AIP-1`: where a module registers what the AI receptionist can do
    // on a call (P99b's Host skills). Dependency-free, so every root resolves it.
    ReceptionistSkillRegistry,
  ],
  exports: [AI_ENGINE, ReceptionistSkillRegistry],
})
export class AiModule {}
