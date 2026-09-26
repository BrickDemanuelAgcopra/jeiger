/**
 * Which vendor answers a capability, and whether it can (`AI-1`).
 *
 * Three questions in one place, because getting any of them wrong produces the
 * same symptom — a feature that silently does not work — and only one of them
 * is a bug:
 *
 * 1. **Has an administrator chosen a provider for this capability?**
 *    `ai.providers` has no default, so on a fresh deployment the answer is no
 *    and every call refuses with `no_provider`. That is a deployment that is
 *    not finished, not one that is broken.
 * 2. **Does that vendor's API offer the capability at all?**
 *    `PROVIDER_CAPABILITIES` says. A deployment that selects Anthropic for
 *    `embed` is *misconfigured*, and saying so here means an operator sees it
 *    on the AI console rather than as a vendor error inside the first search
 *    query somebody runs.
 * 3. **Is the vendor's key deployed, and has this build implemented it?** The
 *    `oauth.providers` rule: a provider whose secret is absent resolves
 *    unavailable rather than broken.
 *
 * ## There is no fallback, deliberately
 *
 * A capability whose configured provider cannot answer **refuses**. It does not
 * try the next adapter. Falling back would mean the choice of which company
 * sees JEIGER's users' text — a data-residency decision somebody made
 * deliberately — being remade by an outage, silently, at three in the morning.
 * An operator who wants a different vendor writes one config row.
 *
 * **P91c amends this, without reversing it (ADR-120).** A failover exists only
 * where an administrator wrote one down in advance: an `integration_providers`
 * row with a **priority** and a **model for the capability** in its settings.
 * Nothing ships with one, so the paragraph above is still what a fresh
 * deployment does; what changed is that the residency decision can now be
 * made ahead of the outage rather than during it. `embed` never fails over —
 * a vector from another model is not comparable with the ones in the index —
 * and a disabled primary (`integration_providers.enabled = false`) resolves
 * `disabled`.
 *
 * ## The model comes from `ai.models`, not from the adapter
 *
 * `ai.models` is keyed by *purpose* — P07 catalogued it as "Model id per AI
 * purpose (summaries, moderation, RAG answers, …)" — and this module reads it
 * by capability, falling back to `AI_DEFAULT_MODEL`. A prompt may pin its own
 * model, which overrides both; see `ai_prompts.model` for why that is
 * discouraged.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  AI_CAPABILITIES,
  AI_FAILOVER_CAPABILITIES,
  PROVIDER_CAPABILITIES,
  integrationProviderKeyOf,
  type AiCapability,
  type AiProviderName,
  type IntegrationProviderKey,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { ConfigValueUnavailableError } from '../../config/config-store.types.js';
import {
  IntegrationRegistry,
  type IntegrationGate,
} from '../../config/integrations/integration-registry.service.js';
import { EnvService } from '../../../env/env.service.js';
import { AI_PROVIDER_ADAPTERS, type AiProviderAdapter } from './ai-provider.port.js';

/** Why a capability cannot be served. Each is a different thing to tell an operator. */
export type ProviderUnavailableReason =
  /** `ai.providers` has no entry, and no `AI_PROVIDER` fallback could serve it. */
  | 'not_selected'
  /** The selected vendor's API does not offer this capability. */
  | 'unsupported'
  /** The selected vendor has no adapter in this build. */
  | 'no_adapter'
  /** The vendor's API key is not deployed. */
  | 'no_key'
  /** P91c: an administrator disabled the vendor in the integration registry. */
  | 'disabled';

export class AiProviderUnavailableError extends Error {
  constructor(
    readonly capability: AiCapability,
    readonly reason: ProviderUnavailableReason,
    readonly provider: AiProviderName | null,
    message: string,
  ) {
    super(message);
    this.name = 'AiProviderUnavailableError';
  }
}

/** A resolved capability: who answers it, and with which model. */
export interface ResolvedProvider {
  readonly adapter: AiProviderAdapter;
  readonly provider: AiProviderName;
  readonly model: string;
}

/** What the admin console renders — every capability, and why it can or cannot run. */
export interface ProviderStatus {
  readonly capability: AiCapability;
  readonly provider: AiProviderName | null;
  readonly model: string | null;
  readonly available: boolean;
  readonly reason: ProviderUnavailableReason | null;
}

@Injectable()
export class ProviderRegistry {
  private readonly logger = new Logger(ProviderRegistry.name);
  private readonly byName: ReadonlyMap<AiProviderName, AiProviderAdapter>;

  constructor(
    @Inject(AI_PROVIDER_ADAPTERS) adapters: readonly AiProviderAdapter[],
    private readonly config: ConfigStore,
    private readonly env: EnvService,
    @Inject(IntegrationRegistry) private readonly integrations: IntegrationGate,
  ) {
    this.byName = new Map(adapters.map((adapter) => [adapter.name, adapter]));
  }

  /** The integration registry's key for a vendor. */
  static keyOf(provider: AiProviderName): IntegrationProviderKey {
    return integrationProviderKeyOf('ai', provider) as IntegrationProviderKey;
  }

  /**
   * The primary (when it can answer) followed by every failover an
   * administrator configured for this capability, in priority order.
   *
   * Throws the primary's {@link AiProviderUnavailableError} when nothing can
   * answer — so a deployment with no failover refuses exactly as before. A
   * capability with no selected provider has no failover either: there is no
   * decision for a failover to stand behind.
   */
  async resolveChain(
    capability: AiCapability,
    modelOverride?: string | null,
  ): Promise<ResolvedProvider[]> {
    let primary: ResolvedProvider | null = null;
    let refusal: AiProviderUnavailableError | null = null;
    try {
      primary = await this.resolve(capability, modelOverride);
    } catch (error) {
      if (!(error instanceof AiProviderUnavailableError)) throw error;
      if (error.reason === 'not_selected' || error.provider === null) throw error;
      refusal = error;
    }
    const selected = primary?.provider ?? refusal?.provider ?? null;
    const chain: ResolvedProvider[] = primary === null ? [] : [primary];
    if (selected !== null && (AI_FAILOVER_CAPABILITIES as readonly string[]).includes(capability)) {
      const keys = await this.integrations.order('ai', [ProviderRegistry.keyOf(selected)]);
      for (const key of keys) {
        const name = key.slice('ai.'.length) as AiProviderName;
        if (name === selected) continue;
        const adapter = this.byName.get(name);
        if (
          adapter === undefined ||
          !PROVIDER_CAPABILITIES[name].includes(capability) ||
          !adapter.supports(capability) ||
          !adapter.isConfigured()
        ) {
          continue;
        }
        // oxlint-disable-next-line no-await-in-loop -- a handful of vendors, each cached.
        const model = (await this.integrations.settingsOf(key)).models?.[capability];
        if (model === undefined) continue;
        chain.push({ adapter, provider: name, model });
      }
    }
    if (chain.length === 0) {
      throw (
        refusal ?? new AiProviderUnavailableError(capability, 'not_selected', null, 'No provider.')
      );
    }
    return chain;
  }

  /**
   * Resolve one capability, or throw saying exactly which of the four checks
   * refused.
   *
   * @param modelOverride A prompt's own `model` column, when it pins one.
   */
  async resolve(
    capability: AiCapability,
    modelOverride?: string | null,
  ): Promise<ResolvedProvider> {
    const provider = await this.selectedProvider(capability);
    if (provider === null) {
      throw new AiProviderUnavailableError(
        capability,
        'not_selected',
        null,
        `No AI provider is configured for "${capability}". Set ai.providers.`,
      );
    }

    if (!PROVIDER_CAPABILITIES[provider].includes(capability)) {
      throw new AiProviderUnavailableError(
        capability,
        'unsupported',
        provider,
        `The ${provider} API does not offer "${capability}".`,
      );
    }

    const adapter = this.byName.get(provider);
    // `supports()` is the *adapter's* answer and can be narrower than the
    // vendor's: Google offers speech through `generateContent` and this build
    // does not implement it. Both refusals are real and they are different.
    if (adapter === undefined || !adapter.supports(capability)) {
      throw new AiProviderUnavailableError(
        capability,
        'no_adapter',
        provider,
        `This build has no ${provider} adapter for "${capability}".`,
      );
    }

    if (!adapter.isConfigured()) {
      throw new AiProviderUnavailableError(
        capability,
        'no_key',
        provider,
        `No API key is deployed for ${provider}.`,
      );
    }

    if (!(await this.integrations.isEnabled(ProviderRegistry.keyOf(provider)))) {
      throw new AiProviderUnavailableError(
        capability,
        'disabled',
        provider,
        `${provider} is disabled in the integration registry.`,
      );
    }

    return { adapter, provider, model: await this.modelFor(capability, modelOverride) };
  }

  /**
   * Every capability's status, for the console.
   *
   * Never throws: a console that could not render because AI is unconfigured
   * would be the one screen an operator needs when AI is unconfigured.
   */
  async statuses(): Promise<readonly ProviderStatus[]> {
    return Promise.all(
      AI_CAPABILITIES.map(async (capability) => {
        try {
          const resolved = await this.resolve(capability);
          return {
            capability,
            provider: resolved.provider,
            model: resolved.model,
            available: true,
            reason: null,
          };
        } catch (error) {
          if (error instanceof AiProviderUnavailableError) {
            return {
              capability,
              provider: error.provider,
              model: null,
              available: false,
              reason: error.reason,
            };
          }
          return {
            capability,
            provider: null,
            model: null,
            available: false,
            reason: 'not_selected' as const,
          };
        }
      }),
    );
  }

  /**
   * `ai.providers[capability]`, falling back to `AI_PROVIDER`.
   *
   * The env fallback is what makes a development environment usable with one
   * variable, and it is *only* a fallback: `ai.providers` is the selection, and
   * `ConfigValueUnavailableError` — which is what `ConfigStore` throws for a
   * key with no row and no catalogued default — is the ordinary state of a
   * deployment that has not chosen yet.
   */
  private async selectedProvider(capability: AiCapability): Promise<AiProviderName | null> {
    try {
      const selection = await this.config.get('ai.providers');
      const chosen = selection[capability];
      if (chosen !== undefined) return chosen;
    } catch (error) {
      if (!(error instanceof ConfigValueUnavailableError)) {
        this.logger.error(
          `could not read ai.providers: ` +
            (error instanceof Error ? error.message : 'unknown error'),
        );
      }
    }

    const fallback = this.env.get('AI_PROVIDER');
    return PROVIDER_CAPABILITIES[fallback].includes(capability) ? fallback : null;
  }

  /** `ai.models[capability]`, then `AI_DEFAULT_MODEL`. An override beats both. */
  private async modelFor(capability: AiCapability, modelOverride?: string | null): Promise<string> {
    if (modelOverride != null && modelOverride.length > 0) return modelOverride;

    try {
      const models = await this.config.get('ai.models');
      const chosen = models[capability];
      if (chosen !== undefined) return chosen;
    } catch (error) {
      if (!(error instanceof ConfigValueUnavailableError)) {
        this.logger.error(
          `could not read ai.models: ` + (error instanceof Error ? error.message : 'unknown error'),
        );
      }
    }

    return this.env.get('AI_DEFAULT_MODEL');
  }
}
