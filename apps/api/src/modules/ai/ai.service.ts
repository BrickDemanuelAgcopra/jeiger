/**
 * `AiService.run(promptKey, vars, ctx)` — the generic entry point (`AI-1`).
 *
 * ## Four gates, in this order, and each is a different kind of no
 *
 * | Gate | Refuses with | Why it is where it is |
 * | --- | --- | --- |
 * | `ai.enabled` | `disabled` | An operator's incident switch. First because it must cost one cached config read to refuse everything. |
 * | the prompt registry | `unknown_prompt` | Nothing to gate until there is something to run — and the row carries the feature key the next gate needs. |
 * | `can()` | `not_entitled` | PDD §6's six steps in one call: flag, geo, mode, plan, role, quota. |
 * | `ai_prompts.daily_limit` | `prompt_limit` | Narrower than the feature key's quota, and per prompt. |
 *
 * Then the guardrails, which are not a gate but a transformation with two
 * refusals of their own (`too_long`, `guardrail`), and then the provider.
 *
 * **The order is not arbitrary.** Each gate is cheaper than the one after it,
 * and each needs what the one before it produced. In particular the kill switch
 * cannot be later: the whole point of `ai.enabled` is that during an incident it
 * stops every call in every module *before* anything reaches a vendor, and a
 * switch that first did a database read would not stop a database incident.
 *
 * ## `can()` consumes, and only once
 *
 * `consume: true` by default, so `event.ai_generate`'s monthly allowance is
 * actually spent — that is what makes it a quota rather than a label. A call
 * that is then refused by a *later* gate has already consumed it, which is the
 * trade `EntitlementInterceptor` exists to undo on the HTTP path and which this
 * service accepts deliberately: the later gates are the prompt's own limit and
 * the guardrails, both of which are configuration the caller can see in advance,
 * and a release path here would be a second place quota accounting could drift.
 * PRD §12.
 *
 * **"Only once" became literal at P84a.** A route gated
 * `@Requires('event.ai_generate')` running a prompt whose `feature_key` is that
 * same key was charging the allowance twice for one generation and giving back
 * one — because `EntitlementInterceptor` releases the *guard's* receipt and
 * knows nothing about this one. `AiRunOptions.consume: false` is how such a
 * caller says the route holds the receipt; it changes who counts and nothing
 * about who is refused.
 *
 * ## `vision()` is this same path with pixels (P84c)
 *
 * All four gates, the same guardrails over the rendered text, the same usage
 * row — `run()` and `vision()` are two names for one private `complete()`. The
 * capability is a **parameter** rather than a property of the row it finds,
 * because the row's capability is what chooses the provider: resolving whatever
 * the row happened to say would let a mistyped key send a deployment's
 * photographs to the vendor it selected for chat. A row of the wrong capability
 * is `unknown_prompt`.
 *
 * Two things pixels add. `ai.max_images_per_call` bounds them and **refuses**
 * rather than truncating, because the prompt text is what names the images
 * (`I1`…`In`) and a quietly shortened array would ask a model about photographs
 * it never received. And **nothing about an image is scrubbed**: the guardrails
 * read text, so what a model may be shown is the caller's decision from start
 * to finish.
 *
 * ## Usage is recorded whatever happens
 *
 * A call that reached a provider is recorded even when the provider failed —
 * tokens were spent on a request the vendor will bill for. A call refused by a
 * gate is recorded as a *refusal* rather than a call, because nothing was spent
 * and counting it would make the error rate on the cost dashboard include
 * people who were correctly told no.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  MissingPromptVariableError,
  costMicrosFor,
  renderPromptTemplate,
  type AiCapability,
  type AiModelPrice,
  type CurrencyCode,
  type FeatureKey,
} from '@jeiger/contracts';
import { isFeatureKey } from '@jeiger/contracts';

import { ConfigStore } from '../config/config-store.service.js';
import {
  IntegrationRegistry,
  type IntegrationGate,
} from '../config/integrations/integration-registry.service.js';
import { ConfigValueUnavailableError } from '../config/config-store.types.js';
import { EntitlementResolver } from '../entitlement/can/entitlement-resolver.service.js';
import {
  AiRefusedError,
  type AiCallContext,
  type AiEmbedResult,
  type AiEnginePort,
  type AiGateKey,
  type AiRunOptions,
  type AiRunResult,
  type AiTranscribeResult,
  type AiVisionImage,
} from './ai.port.js';
import { GuardrailViolationError, GuardrailsService } from './guardrails/guardrails.service.js';
import { guardrailsOf, PromptStore } from './prompts/prompt.store.js';
import { AiProviderError, AiProviderNotConfiguredError } from './providers/ai-provider.port.js';
import {
  AiProviderUnavailableError,
  ProviderRegistry,
} from './providers/provider-registry.service.js';
import { UsageService } from './usage/usage.service.js';

/** What a cost figure falls back to when no price is configured. */
const UNPRICED_CURRENCY: CurrencyCode = 'USD';

@Injectable()
export class AiService implements AiEnginePort {
  private readonly logger = new Logger(AiService.name);

  constructor(
    private readonly prompts: PromptStore,
    private readonly providers: ProviderRegistry,
    private readonly guardrails: GuardrailsService,
    private readonly usage: UsageService,
    private readonly config: ConfigStore,
    @Inject(EntitlementResolver) private readonly entitlements: EntitlementResolver,
    /** P91c: each vendor's per-minute ceiling and the integration error log (ADR-120). */
    @Inject(IntegrationRegistry) private readonly integrations: IntegrationGate,
  ) {}

  /** Gate 1, on its own — the one question a caller can ask cheaply. */
  async isEnabled(): Promise<boolean> {
    try {
      return await this.config.get('ai.enabled');
    } catch (error) {
      /*
       * Fails **closed**. `ai.enabled` has a catalogued default of `true`, so
       * the only way this throws is an unreachable config store — and a kill
       * switch that cannot be read during an incident must not answer "on". The
       * opposite of `FEE_ENGINE`, and for the opposite reason: a fee that fails
       * to resolve costs a commission, while an unreadable kill switch during an
       * incident is the switch not working.
       */
      this.logger.error(
        'could not read ai.enabled; treating AI as disabled: ' +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return false;
    }
  }

  async capabilities(): Promise<readonly { capability: AiCapability; available: boolean }[]> {
    const statuses = await this.providers.statuses();
    return statuses.map((status) => ({
      capability: status.capability,
      available: status.available,
    }));
  }

  async run(
    promptKey: string,
    variables: Readonly<Record<string, string>>,
    context: AiCallContext,
    options: AiRunOptions = {},
  ): Promise<AiRunResult> {
    return this.complete('chat', promptKey, variables, [], context, options);
  }

  /**
   * `run()` with pixels (P84c). See `ai.port.ts` for the three rules that
   * differ; everything else is the same four gates in the same order.
   */
  async vision(
    promptKey: string,
    variables: Readonly<Record<string, string>>,
    images: readonly AiVisionImage[],
    context: AiCallContext,
    options: AiRunOptions = {},
  ): Promise<AiRunResult> {
    return this.complete('vision', promptKey, variables, images, context, options);
  }

  /**
   * The one path `run()` and `vision()` share.
   *
   * `capability` is required rather than read off the row, and that is the
   * decision this refactor carries. A prompt row's `capability` chooses the
   * provider (`ai.providers[capability]`), so resolving whatever the row
   * happened to say would let a mistyped key send a deployment's photographs to
   * the vendor it picked for chat — a data-processing decision made by a typo.
   * A row of the wrong capability is therefore `unknown_prompt`, which is
   * literally true ("no vision prompt is registered under that key") and names
   * the remedy.
   */
  private async complete(
    capability: 'chat' | 'vision',
    promptKey: string,
    variables: Readonly<Record<string, string>>,
    images: readonly AiVisionImage[],
    context: AiCallContext,
    options: AiRunOptions,
  ): Promise<AiRunResult> {
    // Gate 1 — the kill switch.
    await this.assertEnabled(promptKey, context);

    // Gate 2 — the registry. Also supplies the feature key gate 3 needs.
    const row = await this.prompts.findActive(promptKey);
    if (row === null || row.capability !== capability) {
      await this.refuse(promptKey, 'unknown_prompt', context);
      throw new AiRefusedError(
        'unknown_prompt',
        `No active ${capability} prompt is registered for "${promptKey}".`,
      );
    }

    // Gate 3 — `can()`, all six PDD §6 steps. A row with no feature key is a
    // prompt nothing sells and nobody triggers; `assertGateKey` says why.
    await this.assertGateKey(promptKey, row.featureKey, context, options.consume ?? true);

    // Gate 4 — the prompt's own daily ceiling.
    await this.assertUnderDailyLimit(row.key, row.dailyLimit, context);

    const guardrails = guardrailsOf(row);
    const [maxInput, maxOutput, ceiling, maxImages] = await Promise.all([
      this.config.get('ai.max_input_tokens', scopeOf(context)),
      this.config.get('ai.max_output_tokens', scopeOf(context)),
      this.config.get('ai.timeout_ms'),
      this.config.get('ai.max_images_per_call', scopeOf(context)),
    ]);
    // `transcribe`'s rule: the caller may lower the ceiling and never raise it.
    const timeoutMs = Math.min(options.timeoutMs ?? ceiling, ceiling);
    /*
     * The same rule for pixels, and here it is the whole cost of the call: a
     * vision request is billed per image, so an operator lowering
     * `ai.max_images_per_call` during a spend incident has to win over whatever
     * number the caller's own config row holds.
     *
     * Over the ceiling **refuses**, and does not silently send the first N. The
     * prompt text is what names the images — "the images below are, in order,
     * I1…In" — so a call whose pixels were quietly truncated would be asking a
     * model about photographs it was never shown, and every tag past the
     * ceiling would resolve to a candidate that did not travel. That is the one
     * failure ADR-096 §4's whole tag scheme exists to make impossible.
     *
     * `too_long` rather than a new reason: it is the input ceiling refusing,
     * exactly as `min(token_limit, ai.max_input_tokens)` does below, and a
     * caller's remedy is the same — send less.
     *
     * It sits **after** `can()`, beside the text ceiling and for the header's
     * reason rather than by accident: both are configuration a caller can see
     * in advance, and giving one of them its own earlier place in the order
     * would be a second rule for one class of refusal. On the HTTP path
     * `EntitlementInterceptor` releases the guard's receipt when the handler
     * throws, which is what that trade rests on.
     */
    if (images.length > maxImages) {
      await this.refuse(promptKey, 'too_long', context);
      throw new AiRefusedError(
        'too_long',
        `A vision call may carry at most ${String(maxImages)} images; ${String(images.length)} were offered.`,
      );
    }
    // A vision prompt with no pixels is a chat prompt that resolved the wrong
    // provider — the caller has nothing to ask about, and the model would
    // answer anyway.
    if (capability === 'vision' && images.length === 0) {
      await this.refuse(promptKey, 'guardrail', context);
      throw new AiRefusedError('guardrail', 'A vision call needs at least one image.');
    }

    // Render, then scrub, then bound. A missing variable is a hole in the
    // prompt, and a hole produces a plausible answer to the wrong question.
    let rendered: string;
    try {
      rendered = renderPromptTemplate(row.template, variables);
    } catch (error) {
      if (error instanceof MissingPromptVariableError) {
        await this.refuse(promptKey, 'guardrail', context);
        throw new AiRefusedError('guardrail', error.message);
      }
      throw error;
    }

    const system =
      row.params.system === undefined || row.params.system === null
        ? undefined
        : renderPromptTemplate(row.params.system, variables);

    let guarded;
    try {
      guarded = this.guardrails.prepareInput(
        rendered,
        guardrails,
        Math.min(row.tokenLimit ?? maxInput, maxInput),
      );
    } catch (error) {
      if (error instanceof GuardrailViolationError) {
        const reason = error.rule === 'too_long' ? 'too_long' : 'guardrail';
        await this.refuse(promptKey, reason, context);
        throw new AiRefusedError(reason, error.message);
      }
      throw error;
    }

    /*
     * P91c: the primary, then any failover an administrator configured (none by
     * default — `ProviderRegistry.resolveChain`). One budget for the whole
     * chain: a failover never makes a caller wait longer than it asked to.
     */
    const chain = await this.resolveChainFor(promptKey, row.capability, row.model, context);
    if (chain.every((candidate) => candidate.adapter.chat === undefined)) {
      await this.refuse(promptKey, 'no_provider', context);
      throw new AiRefusedError(
        'no_provider',
        `The ${chain[0]?.provider ?? 'selected'} adapter cannot chat.`,
      );
    }
    const deadline = Date.now() + timeoutMs;

    for (const resolved of chain) {
      const chat = resolved.adapter.chat?.bind(resolved.adapter);
      if (chat === undefined) continue;
      const key = ProviderRegistry.keyOf(resolved.provider);
      // oxlint-disable-next-line no-await-in-loop -- failover is sequential by definition.
      if (!(await this.integrations.acquire(key))) {
        // oxlint-disable-next-line no-await-in-loop -- as above.
        await this.integrations.recordError(key, row.capability, 'rate_limited');
        continue;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;

      const startedAt = Date.now();
      try {
        // oxlint-disable-next-line no-await-in-loop -- as above.
        const answer = await chat({
          model: resolved.model,
          messages: [{ role: 'user', content: guarded.text }],
          // Every adapter folds these into the last user turn, in order. They are
          // **not** scrubbed — `scrubPii` reads text, and a face is not something
          // a regex removes — so what a model may be shown is settled entirely by
          // the caller. `ai.port.ts` says so where a caller will read it.
          ...(images.length === 0 ? {} : { images }),
          ...(system === undefined ? {} : { system }),
          maxOutputTokens: this.guardrails.outputCeiling(guardrails, maxOutput),
          ...(row.params.temperature == null ? {} : { temperature: row.params.temperature }),
          ...(row.params.topP == null ? {} : { topP: row.params.topP }),
          ...(row.params.stopSequences === undefined
            ? {}
            : { stopSequences: row.params.stopSequences }),
          timeoutMs: remaining,
        });

        this.guardrails.checkOutput(answer.text, guardrails);

        // oxlint-disable-next-line no-await-in-loop -- as above.
        const { costMicros, currency } = await this.priceOf(answer.model, answer.usage);
        const latencyMs = Date.now() - startedAt;

        // oxlint-disable-next-line no-await-in-loop -- as above.
        await this.usage.recordCall({
          promptKey: row.key,
          promptVersion: row.version,
          capability: row.capability,
          provider: resolved.provider,
          model: answer.model,
          userId: context.userId ?? null,
          region: context.country ?? null,
          usage: answer.usage,
          costMicros,
          currency,
          latencyMs,
          redactions: guarded.redactions,
        });

        return {
          text: answer.text,
          promptKey: row.key,
          promptVersion: row.version,
          model: answer.model,
          provider: resolved.provider,
          usage: answer.usage,
          costMicros,
          currency,
          latencyMs,
          redactions: guarded.redactions,
        };
      } catch (error) {
        // A guardrail on the *output* is not a provider failure, but the tokens
        // were still spent — so it is recorded as a call with an error, not as a
        // refusal.
        const code = errorCodeOf(error);
        // oxlint-disable-next-line no-await-in-loop -- as above.
        await this.usage.recordCall({
          promptKey: row.key,
          promptVersion: row.version,
          capability: row.capability,
          provider: resolved.provider,
          model: resolved.model,
          userId: context.userId ?? null,
          region: context.country ?? null,
          // Unknown: the provider failed before it reported any. Zero rather than
          // a guess, because a guessed token count on a cost report is a number
          // nothing produced.
          usage: { inputTokens: 0, outputTokens: 0 },
          costMicros: 0,
          currency: UNPRICED_CURRENCY,
          latencyMs: Date.now() - startedAt,
          redactions: guarded.redactions,
          error: code,
        });

        // A guardrail is the answer's fault, not the vendor's: no failover.
        if (error instanceof GuardrailViolationError) {
          throw new AiRefusedError('guardrail', error.message);
        }
        // oxlint-disable-next-line no-await-in-loop -- as above.
        await this.integrations.recordError(key, row.capability, code);
      }
    }
    throw new AiRefusedError('provider_error', 'The AI provider could not answer.');
  }

  async embed(
    input: readonly string[],
    featureKey: AiGateKey,
    context: AiCallContext,
    dimension?: number,
  ): Promise<AiEmbedResult> {
    await this.assertEnabled('embed', context);
    await this.assertGateKey('embed', featureKey, context);

    const resolved = await this.resolveProvider('embed', 'embed', null, context);
    if (resolved.adapter.embed === undefined) {
      throw new AiRefusedError('no_provider', `The ${resolved.provider} adapter cannot embed.`);
    }

    // P91c: the registry's ceiling and error log, and **no** failover — a
    // vector from another model is not comparable with the index.
    const key = ProviderRegistry.keyOf(resolved.provider);
    if (!(await this.integrations.acquire(key))) {
      await this.integrations.recordError(key, 'embed', 'rate_limited');
      throw new AiRefusedError('provider_error', 'The AI provider is at its rate limit.');
    }

    const timeoutMs = await this.config.get('ai.timeout_ms');
    const startedAt = Date.now();

    try {
      const answer = await resolved.adapter.embed({
        model: resolved.model,
        input,
        ...(dimension === undefined ? {} : { dimensions: dimension }),
        timeoutMs,
      });

      const { costMicros, currency } = await this.priceOf(answer.model, answer.usage);

      await this.usage.recordCall({
        promptKey: 'embed',
        promptVersion: null,
        capability: 'embed',
        provider: resolved.provider,
        model: answer.model,
        userId: context.userId ?? null,
        region: context.country ?? null,
        usage: answer.usage,
        costMicros,
        currency,
        latencyMs: Date.now() - startedAt,
        // An embedding is of raw text the caller supplied; there is no template
        // and therefore no per-prompt scrub configuration to apply. P83 scrubs
        // before it calls, if the corpus needs it.
        redactions: {},
      });

      return {
        vectors: answer.vectors,
        model: answer.model,
        provider: resolved.provider,
        usage: answer.usage,
        costMicros,
        currency,
      };
    } catch (error) {
      await this.usage.recordCall({
        promptKey: 'embed',
        promptVersion: null,
        capability: 'embed',
        provider: resolved.provider,
        model: resolved.model,
        userId: context.userId ?? null,
        region: context.country ?? null,
        usage: { inputTokens: 0, outputTokens: 0 },
        costMicros: 0,
        currency: UNPRICED_CURRENCY,
        latencyMs: Date.now() - startedAt,
        redactions: {},
        error: errorCodeOf(error),
      });
      await this.integrations.recordError(key, 'embed', errorCodeOf(error));
      throw new AiRefusedError('provider_error', 'The AI provider could not answer.');
    }
  }

  /**
   * `SRCH-2`'s voice search, and the receptionist's ear later.
   *
   * The same shape as `embed` — no prompt row, so no template, no guardrails
   * configuration and no `feature_key` to read — with one difference that is
   * not cosmetic: **the audio is never written anywhere.** It arrives as a
   * request body, goes to the vendor, and the only thing kept is the text and
   * the usage row. A recording of somebody's voice is the most personal thing
   * this module handles, and neither the log line below nor `ai_usage_daily`
   * carries a byte of it.
   *
   * `options.timeoutMs` is the caller's, and it bounds the wait below
   * `ai.timeout_ms` for the reason `ai.port.ts` gives: sixty seconds is a
   * sensible ceiling for a batch job and an unacceptable one for a request an
   * API replica is holding open.
   */
  async transcribe(
    audio: Buffer,
    mimeType: string,
    featureKey: AiGateKey,
    context: AiCallContext,
    options: {
      readonly language?: string | undefined;
      readonly timeoutMs?: number | undefined;
    } = {},
  ): Promise<AiTranscribeResult> {
    await this.assertEnabled('transcribe', context);
    await this.assertGateKey('transcribe', featureKey, context);

    const chain = await this.resolveChainFor('transcribe', 'transcribe', null, context);
    if (chain.every((candidate) => candidate.adapter.transcribe === undefined)) {
      throw new AiRefusedError(
        'no_provider',
        `The ${chain[0]?.provider ?? 'selected'} adapter cannot transcribe.`,
      );
    }

    const ceiling = await this.config.get('ai.timeout_ms');
    // The caller may lower the bound and never raise it — the rule
    // `min(ai_prompts.token_limit, ai.max_input_tokens)` states for input size.
    // P91c: one budget for the whole failover chain.
    const deadline = Date.now() + Math.min(options.timeoutMs ?? ceiling, ceiling);

    for (const resolved of chain) {
      const transcribeWith = resolved.adapter.transcribe?.bind(resolved.adapter);
      if (transcribeWith === undefined) continue;
      const key = ProviderRegistry.keyOf(resolved.provider);
      // oxlint-disable-next-line no-await-in-loop -- failover is sequential by definition.
      if (!(await this.integrations.acquire(key))) {
        // oxlint-disable-next-line no-await-in-loop -- as above.
        await this.integrations.recordError(key, 'transcribe', 'rate_limited');
        continue;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      const startedAt = Date.now();

      try {
        // oxlint-disable-next-line no-await-in-loop -- as above.
        const answer = await transcribeWith({
          model: resolved.model,
          audio,
          mimeType,
          ...(options.language === undefined ? {} : { language: options.language }),
          timeoutMs: remaining,
        });

        // oxlint-disable-next-line no-await-in-loop -- as above.
        const { costMicros, currency } = await this.priceOf(answer.model, answer.usage);

        // oxlint-disable-next-line no-await-in-loop -- as above.
        await this.usage.recordCall({
          promptKey: 'transcribe',
          promptVersion: null,
          capability: 'transcribe',
          provider: resolved.provider,
          model: answer.model,
          userId: context.userId ?? null,
          region: context.country ?? null,
          usage: answer.usage,
          costMicros,
          currency,
          latencyMs: Date.now() - startedAt,
          redactions: {},
        });

        return {
          text: answer.text,
          model: answer.model,
          provider: resolved.provider,
          usage: answer.usage,
          costMicros,
          currency,
        };
      } catch (error) {
        const code = errorCodeOf(error);
        // oxlint-disable-next-line no-await-in-loop -- as above.
        await this.usage.recordCall({
          promptKey: 'transcribe',
          promptVersion: null,
          capability: 'transcribe',
          provider: resolved.provider,
          model: resolved.model,
          userId: context.userId ?? null,
          region: context.country ?? null,
          usage: { inputTokens: 0, outputTokens: 0 },
          costMicros: 0,
          currency: UNPRICED_CURRENCY,
          latencyMs: Date.now() - startedAt,
          redactions: {},
          error: code,
        });
        // oxlint-disable-next-line no-await-in-loop -- as above.
        await this.integrations.recordError(key, 'transcribe', code);
      }
    }
    throw new AiRefusedError('provider_error', 'The AI provider could not answer.');
  }

  /* ---------------------------------------------------------------- gates */

  /**
   * The entitlement gate, for `embed`/`transcribe` and — since P84b — for a
   * prompt row whose `feature_key` is null.
   *
   * `null` skips `can()` — deliberately, and `AiGateKey` is where the argument
   * is written out. In short: §29 sells no tier of semantic, natural-language
   * or voice search, of a business summary or of a lead summary, so a key
   * would refuse every account at the `plan` step rather than gate anything;
   * and the indexer and the two P84b jobs have no account to resolve against
   * at all. A key that is *not* `null` must still be a catalogued one: a typo
   * silently resolving to "no gate" is exactly the failure this rejects.
   *
   * Note what does **not** change: gates 1, 2 and 4 all still run, so a null
   * key is refused by the kill switch, by an unregistered or inactive prompt
   * and by the row's own `daily_limit` — which for an unattended caller is
   * counted against one shared bucket and is therefore the cost ceiling.
   */
  private async assertGateKey(
    promptKey: string,
    featureKey: AiGateKey,
    context: AiCallContext,
    consume = true,
  ): Promise<void> {
    if (featureKey === null) return;
    if (!isFeatureKey(featureKey)) {
      throw new AiRefusedError('not_entitled', `"${featureKey}" is not a catalogued feature key.`);
    }
    await this.assertEntitled(promptKey, featureKey, context, consume);
  }

  private async assertEnabled(promptKey: string, context: AiCallContext): Promise<void> {
    if (await this.isEnabled()) return;
    await this.refuse(promptKey, 'disabled', context);
    throw new AiRefusedError('disabled', 'AI is switched off on this deployment.');
  }

  private async assertEntitled(
    promptKey: string,
    featureKey: FeatureKey,
    context: AiCallContext,
    consume = true,
  ): Promise<void> {
    /*
     * `consume: true` by default — that is what makes `event.ai_generate` a
     * quota rather than a label. See the header for what the service accepts
     * by consuming before the last two gates.
     *
     * A caller passes `false` only when its own **route** carries
     * `@Requires(<this same key>)`, because `RequiresGuard` has then already
     * charged the unit and `EntitlementInterceptor` is what gives it back. See
     * `AiRunOptions.consume`.
     */
    const decision = await this.entitlements.can(
      {
        ...(context.userId === undefined ? {} : { userId: context.userId }),
        ...(context.audience === undefined ? {} : { audience: context.audience }),
        ...(context.roles === undefined ? {} : { roles: context.roles }),
        ...(context.country === undefined ? {} : { country: context.country }),
        ...(context.city === undefined ? {} : { city: context.city }),
        ...(context.ageYears === undefined ? {} : { ageYears: context.ageYears }),
        ...(context.categoryIds === undefined ? {} : { categoryIds: context.categoryIds }),
      },
      featureKey,
      { consume },
    );

    if (decision.allowed) return;

    await this.refuse(promptKey, 'not_entitled', context, decision.reason);
    throw new AiRefusedError(
      'not_entitled',
      `This account may not use "${featureKey}".`,
      decision.reason,
    );
  }

  /**
   * The prompt's own daily ceiling.
   *
   * Read from the aggregate rather than a Redis counter: this is a *daily*
   * bound on an expensive call rather than a per-second rate limit, so one
   * indexed read is proportionate — and the number is then the same one the
   * console shows, with no second source of truth to drift.
   *
   * An anonymous caller shares one bucket, which is a real limitation and the
   * honest one: there is no account to attribute to, and inventing a key from
   * an address would be the IP-address-shaped identifier this platform refuses
   * to store anywhere.
   */
  private async assertUnderDailyLimit(
    promptKey: string,
    promptLimit: number | null,
    context: AiCallContext,
  ): Promise<void> {
    const fallback = await this.config.get('ai.default_daily_limit', scopeOf(context));
    const limit = promptLimit ?? fallback;
    if (limit === null) return;

    const used = await this.usage.callsToday(context.userId ?? null, promptKey);
    if (used < limit) return;

    await this.refuse(promptKey, 'prompt_limit', context);
    throw new AiRefusedError(
      'prompt_limit',
      `This prompt allows ${limit} calls a day and ${used} have been made.`,
    );
  }

  private async resolveProvider(
    promptKey: string,
    capability: AiCapability,
    modelOverride: string | null,
    context: AiCallContext,
  ) {
    try {
      return await this.providers.resolve(capability, modelOverride);
    } catch (error) {
      if (
        error instanceof AiProviderUnavailableError ||
        error instanceof AiProviderNotConfiguredError
      ) {
        await this.refuse(promptKey, 'no_provider', context);
        throw new AiRefusedError('no_provider', error.message);
      }
      throw error;
    }
  }

  /** `resolveProvider` for a failover chain (P91c): the same refusal when nothing can answer. */
  private async resolveChainFor(
    promptKey: string,
    capability: AiCapability,
    modelOverride: string | null,
    context: AiCallContext,
  ) {
    try {
      return await this.providers.resolveChain(capability, modelOverride);
    } catch (error) {
      if (
        error instanceof AiProviderUnavailableError ||
        error instanceof AiProviderNotConfiguredError
      ) {
        await this.refuse(promptKey, 'no_provider', context);
        throw new AiRefusedError('no_provider', error.message);
      }
      throw error;
    }
  }

  /* --------------------------------------------------------------- pricing */

  /**
   * What one call cost, from `ai.model_pricing`.
   *
   * An unpriced model costs zero and the call is still counted: the call
   * happened, and a dashboard that silently omitted unpriced models would
   * understate usage without saying so. `ai.model_pricing` has no default, so
   * on a fresh deployment *every* model is unpriced — which the console shows as
   * exactly what it is.
   */
  private async priceOf(
    model: string,
    usage: { inputTokens: number; outputTokens: number },
  ): Promise<{ costMicros: number; currency: CurrencyCode }> {
    let price: AiModelPrice | undefined;
    try {
      price = (await this.config.get('ai.model_pricing'))[model];
    } catch (error) {
      if (!(error instanceof ConfigValueUnavailableError)) {
        this.logger.error(
          'could not read ai.model_pricing: ' +
            (error instanceof Error ? error.message : 'unknown error'),
        );
      }
    }

    return {
      costMicros: costMicrosFor(usage, price),
      currency: price?.currency ?? UNPRICED_CURRENCY,
    };
  }

  /** One refusal, recorded and never thrown from. */
  private async refuse(
    promptKey: string,
    reason: Parameters<UsageService['recordRefusal']>[0]['reason'],
    context: AiCallContext,
    denyReason?: string,
  ): Promise<void> {
    await this.usage.recordRefusal({
      promptKey,
      reason,
      userId: context.userId ?? null,
      region: context.country ?? null,
      ...(denyReason === undefined ? {} : { denyReason }),
    });
  }
}

/** A config scope from a call context. Region and plan are what `ai.*` keys vary by. */
function scopeOf(context: AiCallContext): { region?: string } {
  return context.country === undefined ? {} : { region: context.country };
}

/**
 * A short machine-readable code for a failure.
 *
 * Deliberately **not** the message: a vendor's message can carry a fragment of
 * the prompt, and this string lands in an `analytics_events` row that the whole
 * point of this module's logging design is to keep free of user content.
 */
function errorCodeOf(error: unknown): string {
  if (error instanceof GuardrailViolationError) return `guardrail_${error.phase}`;
  if (error instanceof AiProviderError) {
    return error.status === null ? 'provider_error' : `provider_${error.status}`;
  }
  if (error instanceof AiProviderNotConfiguredError) return 'not_configured';
  return 'unknown';
}
