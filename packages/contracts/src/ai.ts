/**
 * The AI module's vocabulary (`AI-1`).
 *
 * PRD `AI-1` is one sentence — "Single AI administration for search, summaries,
 * vision, receptionist, profile guidance, safety models, event generation …
 * global kill switch; usage/cost dashboard" — and feature map §33 gives four
 * rows of features and one row of administration. Neither names a provider, a
 * model, a price or a prompt. So what is fixed here is the *shape* of all of
 * that, and nothing that is a purchasing decision.
 *
 * ## Four rules
 *
 * **1. A capability is not a provider.** No vendor covers all five, and which
 * ones a vendor covers changes. `AI_CAPABILITIES` is what a caller asks for and
 * `AI_PROVIDERS` is who might answer; the mapping is a config row
 * (`ai.providers`), and a capability nothing is configured for refuses rather
 * than falling back — a silent fallback to a different vendor is a data-residency
 * decision made by an outage.
 *
 * **2. Cost is integer micro-units of currency, and it is not money in the
 * `transactions` sense.** A million input tokens costs single-digit dollars, so
 * a single call costs a fraction of a cent and minor units cannot represent it.
 * More importantly an AI bill is a platform *operating cost*, not a movement
 * between a payer and a payee — putting it in the ledger would make GMV include
 * money JEIGER spent. It lives in `ai_usage_daily`. Recorded as PRD §12.
 *
 * **3. A prompt is versioned and never rewritten.** The same argument
 * `fee_schedule` makes: a summary produced last March was produced by a
 * specific template against a specific model, and editing that row in place
 * erases the only record of what produced it. A change is a new version; one
 * version per key is active.
 *
 * **4. A refusal says which gate refused.** `AI_REFUSAL_REASONS` is closed, so
 * a caller in P84 can tell "the kill switch is on" from "this account is out of
 * quota" from "there is no such prompt" — three things with three different
 * remedies, and a single `false` would make all of them "AI is broken".
 */

import { z } from 'zod';
import { FeatureKeySchema } from './feature-keys.js';
import { PII_KINDS } from './pii.js';
import { CurrencyCodeSchema, IdSchema, IsoDateTimeSchema } from './primitives.js';

/*
 * ---------------------------------------------------------------------------
 * Capabilities and providers
 * ---------------------------------------------------------------------------
 */

/**
 * What the `ai` module can be asked to do.
 *
 * Exactly the five PDD §4 names for this module — "provider abstraction,
 * prompts, RAG, vision, speech" — with speech split into its two directions,
 * because a provider that transcribes does not necessarily synthesise and a
 * single `speech` capability could not express that.
 *
 * `embed` is here for PDD §11: "embeddings generated through the `ai` module
 * provider abstraction". P83 is its first caller.
 */
export const AI_CAPABILITIES = ['chat', 'embed', 'vision', 'transcribe', 'speak'] as const;
export const AiCapabilitySchema = z.enum(AI_CAPABILITIES);
export type AiCapability = z.infer<typeof AiCapabilitySchema>;

/**
 * The vendors with an adapter.
 *
 * `openai` is the OpenAI-compatible adapter: it takes a `baseURL`, so it also
 * serves Azure OpenAI, a self-hosted vLLM or any gateway speaking the same
 * wire format. That is why the P27 prompt writes "OpenAI-compatible" rather
 * than "OpenAI", and it is the reason there are three adapters rather than a
 * dozen.
 */
export const AI_PROVIDERS = ['openai', 'anthropic', 'google'] as const;
export const AiProviderNameSchema = z.enum(AI_PROVIDERS);
export type AiProviderName = z.infer<typeof AiProviderNameSchema>;

/**
 * Which capabilities each vendor's API actually offers, as of the pinned SDKs.
 *
 * Read off the installed type definitions rather than from memory — the
 * discipline CLAUDE.md requires and that P26 found the value of. Two of these
 * are load-bearing rather than cosmetic:
 *
 * - **Anthropic has no embeddings**, no transcription and no speech
 *   synthesis. `@anthropic-ai/sdk@0.125.0` exposes `messages` and nothing that
 *   answers any of the other three. A deployment that selects Anthropic for
 *   `embed` is misconfigured, and `ProviderRegistry` says so at resolution time
 *   rather than failing on the first search query.
 * - **Google's speech is `generateContent` with an audio modality**, not a
 *   dedicated endpoint, which is why `speak` is listed for it and
 *   `transcribe` is too — an audio part in `contents` is how both work.
 *
 * This is a statement about the *vendor*, not about what JEIGER has bought. A
 * deployment still has to select a provider per capability in `ai.providers`
 * and deploy its key.
 */
export const PROVIDER_CAPABILITIES: Readonly<Record<AiProviderName, readonly AiCapability[]>> = {
  openai: ['chat', 'embed', 'vision', 'transcribe', 'speak'],
  anthropic: ['chat', 'vision'],
  google: ['chat', 'embed', 'vision', 'transcribe', 'speak'],
};

export function providerSupports(provider: AiProviderName, capability: AiCapability): boolean {
  return PROVIDER_CAPABILITIES[provider].includes(capability);
}

/*
 * ---------------------------------------------------------------------------
 * Usage and cost
 * ---------------------------------------------------------------------------
 */

/** What one call consumed, as every provider reports it. */
export const AiUsageSchema = z
  .object({
    inputTokens: z.int().nonnegative(),
    outputTokens: z.int().nonnegative(),
  })
  .strict();
export type AiUsage = z.infer<typeof AiUsageSchema>;

/**
 * What one model costs, as the vendor publishes it.
 *
 * **Per *million* tokens, in micro-units of `currency`** — the unit vendors
 * quote in, so an administrator copying a price list does not have to convert
 * and get it wrong. `$3.00 per million input tokens` is `inputPerMillion:
 * 3_000_000`. Rule 2.
 */
export const AiModelPriceSchema = z
  .object({
    inputPerMillion: z.int().nonnegative(),
    outputPerMillion: z.int().nonnegative(),
    currency: CurrencyCodeSchema,
  })
  .strict();
export type AiModelPrice = z.infer<typeof AiModelPriceSchema>;

/** `ai.model_pricing` — a price per model id. */
export const AiModelPricingSchema = z.record(z.string().min(1), AiModelPriceSchema);
export type AiModelPricing = z.infer<typeof AiModelPricingSchema>;

/**
 * What one call cost, in micro-units.
 *
 * Integer arithmetic with the division **last**, so the rounding happens once
 * rather than twice: `(tokens × pricePerMillion) / 1e6`, floored. Flooring
 * rather than rounding, because this is an estimate of somebody else's invoice
 * and an estimate that drifts *upward* over millions of calls would have JEIGER
 * reporting a cost it did not incur. The provider's own bill is the authority;
 * this is what the dashboard shows between invoices.
 *
 * A model with no price entry costs `0`, not `null`: the call happened, and a
 * dashboard that silently omitted unpriced models would understate usage
 * without saying so. The *count* is still right and the console can show which
 * models lack a price.
 */
export const TOKENS_PER_PRICE_UNIT = 1_000_000;

export function costMicrosFor(usage: AiUsage, price: AiModelPrice | undefined): number {
  if (price === undefined) return 0;
  const input = Math.floor((usage.inputTokens * price.inputPerMillion) / TOKENS_PER_PRICE_UNIT);
  const output = Math.floor((usage.outputTokens * price.outputPerMillion) / TOKENS_PER_PRICE_UNIT);
  return input + output;
}

/*
 * ---------------------------------------------------------------------------
 * Guardrails
 * ---------------------------------------------------------------------------
 */

/**
 * The guardrails one prompt runs under.
 *
 * Per prompt rather than global, for the reason `pii.ts` rule 2 gives: scrubbing
 * an address out of "summarise this review" is correct and out of "does this
 * look like a scam" destroys the signal. A prompt that sets none inherits the
 * `ai.max_*_tokens` ceilings and scrubs nothing.
 */
export const AiGuardrailsSchema = z
  .object({
    /**
     * Which `pii.ts` detectors run on the rendered prompt before it is sent.
     *
     * Absent means **none**. Not "all": a guardrail that turns itself on is one
     * an administrator did not choose, and the cost of being wrong is a feature
     * that mysteriously cannot see the data it was given.
     */
    scrubPii: z.array(z.enum(PII_KINDS)).default([]),
    /**
     * Substrings refused outright in the *rendered* prompt.
     *
     * A blunt instrument and deliberately so — this is the break-glass for "a
     * caller is interpolating something it should not", not a jailbreak
     * detector. Real prompt-injection defence needs a model and is P85's.
     */
    denyInput: z.array(z.string().min(1).max(200)).max(50).default([]),
    /** The same on the way back, for a model that echoes something it should not. */
    denyOutput: z.array(z.string().min(1).max(200)).max(50).default([]),
    /** Overrides `ai.max_output_tokens` downward for this prompt. Never upward. */
    maxOutputTokens: z.int().positive().max(200_000).nullish(),
  })
  .strict();
export type AiGuardrails = z.infer<typeof AiGuardrailsSchema>;

/** What a prompt with no configured guardrails runs under. */
export const DEFAULT_GUARDRAILS: AiGuardrails = {
  scrubPii: [],
  denyInput: [],
  denyOutput: [],
  maxOutputTokens: null,
};

/*
 * ---------------------------------------------------------------------------
 * The prompt registry
 * ---------------------------------------------------------------------------
 */

/**
 * Model parameters, passed through to whichever adapter answers.
 *
 * A closed set rather than an open record: every one of these is understood by
 * all three adapters, and an open record would let an administrator write a
 * vendor-specific key that silently does nothing on the other two.
 */
export const AiPromptParamsSchema = z
  .object({
    temperature: z.number().min(0).max(2).nullish(),
    topP: z.number().min(0).max(1).nullish(),
    stopSequences: z.array(z.string().min(1).max(200)).max(8).default([]),
    /** Prepended as a system instruction. Rendered with the same variables. */
    system: z.string().max(20_000).nullish(),
  })
  .strict();
export type AiPromptParams = z.infer<typeof AiPromptParamsSchema>;

/**
 * The write body of the prompt console — the P27 prompt's column list, plus
 * the three columns it needs to be enforceable.
 *
 * `key` and `version` are absent: both are identity. A version is assigned by
 * the service (the next one for that key), because two administrators editing
 * the same prompt would otherwise both write version 4.
 */
export const AiPromptInputSchema = z
  .object({
    /** What the template is for. Free text; there is no catalogue of prompt keys. */
    description: z.string().trim().max(2_000).nullish(),
    capability: AiCapabilitySchema,
    /** Mustache-style `{{var}}` placeholders; see `renderPromptTemplate`. */
    template: z.string().min(1).max(100_000),
    /**
     * The model id, or `null` to resolve through `ai.models[capability]`.
     *
     * Null is the better default: a model id pinned on a prompt row is a
     * purchasing decision frozen into content, and the central setting exists
     * so a deployment can change model without editing every prompt.
     */
    model: z.string().trim().min(1).max(200).nullish(),
    params: AiPromptParamsSchema.default({ stopSequences: [] }),
    guardrails: AiGuardrailsSchema.default(DEFAULT_GUARDRAILS),
    /**
     * The `can()` key that gates this prompt, or `null`.
     *
     * **`null` is a real answer and not a hole** — `AiGateKey`'s argument,
     * which P83b wrote for `embed()` and P84b applies here because the first
     * prompts that run for *nobody* arrived with it. A business digest and a
     * lead summary are written by `api-worker` with no account in the request:
     * there is no plan to resolve against, and naming a key anyway would not
     * restrict the feature, it would refuse **every** call at `can()`'s `plan`
     * step (q543). §29's matrix sells no tier of either.
     *
     * What gates a null-keyed prompt instead is everything else in the chain
     * and it is not thin: `ai.enabled`, whether a provider is configured, the
     * flag the caller asks before it enqueues, `ai_prompts.active`, and this
     * row's own `daily_limit` — which for an unattended job is the *real* cost
     * ceiling, since it is counted against one bucket rather than per account.
     * A prompt a *person* triggers should still name a key, and the console
     * says so.
     */
    featureKey: FeatureKeySchema.nullish(),
    /**
     * **Advisory. Nothing enforces it.**
     *
     * The P27 prompt's column list names `plan_required`, and CLAUDE.md forbids
     * branching on plan names — "Never branch on plan names or regions in
     * code". Both are true at once only if this column is a *label*: the
     * console shows "this prompt is for Premium", and the actual gate is
     * `featureKey` → `can()` → the entitlement matrix, which is where "which
     * plan grants what" is data. `AiService` never reads it. PRD §12.
     */
    planRequired: IdSchema.nullish(),
    /**
     * Calls per account per day for *this prompt*, beyond whatever `can()` said.
     *
     * Narrower than the feature key's quota and independently useful: two
     * prompts can share `ai.assistant` and have very different costs, and
     * `event.ai_generate`'s quota is the organizer's monthly allowance rather
     * than a per-prompt rate limit. `null` means only `can()` bounds it.
     */
    dailyLimit: z.int().positive().max(100_000).nullish(),
    /** Ceiling on *input* tokens for this prompt; `ai.max_input_tokens` otherwise. */
    tokenLimit: z.int().positive().max(2_000_000).nullish(),
  })
  .strict();
export type AiPromptInput = z.infer<typeof AiPromptInputSchema>;

/** One `ai_prompts` row. */
export const AiPromptSchema = AiPromptInputSchema.extend({
  id: IdSchema,
  key: z.string(),
  version: z.int().positive(),
  active: z.boolean(),
  updatedBy: IdSchema.nullable(),
  createdAt: IsoDateTimeSchema,
}).strict();
export type AiPrompt = z.infer<typeof AiPromptSchema>;

/**
 * A prompt key: lower_snake_case, dotted.
 *
 * There is **no catalogue** of prompt keys, unlike feature keys, flag keys,
 * config keys and notification templates. Those four are closed because code
 * references them by name; a prompt key is referenced by the *feature* that
 * runs it, and closing the set here would mean a content change needing a
 * deploy. The pattern is the only constraint, so a key is at least
 * well-formed. PRD §12 records the asymmetry.
 *
 * This comment predicted `search.rag_answer` when P83 was still one prompt.
 * It shipped as **`qa.business_answer`** (`qa.rag_prompt_key`): the feature
 * that runs it answers a business's Q&A from `modules/content`, and naming it
 * after a module it does not live in would mislead every reader of
 * `ai_prompts` afterwards. That the prediction could be wrong without breaking
 * anything is the point of not having a catalogue. PRD §12 q562.
 */
export const AiPromptKeySchema = z
  .string()
  .regex(/^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)*$/u, 'Expected a dotted lower_snake_case key')
  .min(3)
  .max(120);

/*
 * ---------------------------------------------------------------------------
 * Rendering
 * ---------------------------------------------------------------------------
 */

/** A `{{name}}` placeholder. Whitespace inside the braces is tolerated. */
const PLACEHOLDER = /\{\{\s*([a-zA-Z][a-zA-Z0-9_]*)\s*\}\}/g;

/** Every variable a template references, in first-seen order, without duplicates. */
export function promptVariables(template: string): string[] {
  const seen = new Set<string>();
  for (const match of template.matchAll(PLACEHOLDER)) {
    const name = match[1];
    if (name !== undefined) seen.add(name);
  }
  return [...seen];
}

/** A template referencing a variable the caller did not supply. */
export class MissingPromptVariableError extends Error {
  constructor(readonly missing: readonly string[]) {
    super(`The prompt template needs variables nothing supplied: ${missing.join(', ')}.`);
    this.name = 'MissingPromptVariableError';
  }
}

/**
 * Substitute `{{var}}` and nothing else.
 *
 * **Not Handlebars**, unlike the notification templates. Those render into
 * email, where conditionals and loops earn their keep and the output is HTML a
 * human reads. A prompt is a string handed to a model, and every construct
 * beyond substitution is a way for template logic to change what the model is
 * asked without that being visible in the stored template. The notification
 * engine's own header makes the opposite trade for the opposite reason.
 *
 * **A missing variable throws.** The notification engine refuses a trigger
 * whose variables are incomplete for the same reason: "Your code is ." is worse
 * than a failed job, because nobody finds out. Here it is worse still — a
 * prompt with a hole in it produces a plausible answer to the wrong question.
 *
 * Values are substituted verbatim. There is no escaping, because there is no
 * syntax to escape *into*: a model reads prose. What stops a value carrying an
 * instruction is the guardrails' `denyInput` and, from P85, a real injection
 * detector — not an escaper that would only give false assurance.
 */
export function renderPromptTemplate(
  template: string,
  variables: Readonly<Record<string, string>>,
): string {
  const missing = promptVariables(template).filter((name) => variables[name] === undefined);
  if (missing.length > 0) throw new MissingPromptVariableError(missing);

  return template.replaceAll(PLACEHOLDER, (_match, name: string) => variables[name] ?? '');
}

/*
 * ---------------------------------------------------------------------------
 * Refusals
 * ---------------------------------------------------------------------------
 */

/**
 * Why a call did not happen. Closed, and ordered by the gate that refused.
 *
 * Rule 4. `disabled` and `quota` in particular must be distinguishable: the
 * first is an operator's incident switch and the second is the subscriber's own
 * allowance, and a client that showed "upgrade your plan" for the first would
 * be selling a plan that would not help.
 */
export const AI_REFUSAL_REASONS = [
  /** `ai.enabled` is false — the global kill switch. */
  'disabled',
  /** No `ai_prompts` row is active for that key. */
  'unknown_prompt',
  /** `can()` said no. `denyReason` carries which of its six steps. */
  'not_entitled',
  /** The prompt's own `daily_limit`, beyond whatever `can()` allowed. */
  'prompt_limit',
  /** The rendered prompt is longer than `tokenLimit` / `ai.max_input_tokens`. */
  'too_long',
  /** A `denyInput` / `denyOutput` substring matched. */
  'guardrail',
  /** No provider is configured for the capability, or its key is not deployed. */
  'no_provider',
  /** The provider answered with an error, or did not answer inside the timeout. */
  'provider_error',
] as const;
export const AiRefusalReasonSchema = z.enum(AI_REFUSAL_REASONS);
export type AiRefusalReason = z.infer<typeof AiRefusalReasonSchema>;

/*
 * ---------------------------------------------------------------------------
 * Usage read models (feature map §33's last row)
 * ---------------------------------------------------------------------------
 */

/** One `ai_usage_daily` row, as the console renders it. */
export const AiUsageRowSchema = z
  .object({
    day: z.string(),
    userId: IdSchema.nullable(),
    promptKey: z.string(),
    model: z.string(),
    calls: z.int().nonnegative(),
    errors: z.int().nonnegative(),
    inputTokens: z.int().nonnegative(),
    outputTokens: z.int().nonnegative(),
    costMicros: z.int().nonnegative(),
    currency: CurrencyCodeSchema,
  })
  .strict();
export type AiUsageRow = z.infer<typeof AiUsageRowSchema>;

/** One bucket of the usage/cost dashboard. */
export const AiUsageBucketSchema = z
  .object({
    key: z.string(),
    calls: z.int().nonnegative(),
    errors: z.int().nonnegative(),
    inputTokens: z.int().nonnegative(),
    outputTokens: z.int().nonnegative(),
    costMicros: z.int().nonnegative(),
    currency: CurrencyCodeSchema,
  })
  .strict();
export type AiUsageBucket = z.infer<typeof AiUsageBucketSchema>;

/** How the dashboard slices usage. */
export const AI_USAGE_DIMENSIONS = ['prompt', 'model', 'day', 'user'] as const;
export const AiUsageDimensionSchema = z.enum(AI_USAGE_DIMENSIONS);
export type AiUsageDimension = z.infer<typeof AiUsageDimensionSchema>;

/**
 * The `analytics_events.event_type` values this module produces.
 *
 * Dotted names under one prefix, as `AnalyticsEvent.type` requires — and
 * `ai.completion` is the exact example that service's own header names as a
 * future producer.
 */
export const AI_EVENT_TYPES = {
  completion: 'ai.completion',
  error: 'ai.error',
  refusal: 'ai.refusal',
} as const;
