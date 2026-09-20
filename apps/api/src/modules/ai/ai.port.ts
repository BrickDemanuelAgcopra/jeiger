/**
 * `AI_ENGINE` — "run this prompt", for every module that will ever use a model
 * (`AI-1`).
 *
 * PDD §4 gives `modules/ai` "provider abstraction, prompts, RAG, vision,
 * speech, guardrails, usage/cost" and four later prompts are blocked on it:
 * semantic search (P83) wants `embed`, event and gift generation (P84) wants
 * `run`, the media and safety detectors (P85) want `vision`, and the AI
 * receptionist (P99) wants `transcribe` and `speak`. Not one of them may read
 * `ai_prompts`, call a vendor SDK, or write `ai_usage_daily` — so the question
 * is a port, exactly as `FEE_ENGINE`, `LEDGER` and `RESTRICTIONS` are.
 *
 * ## Every method refuses the same way
 *
 * `AiRefusedError`, with a closed `reason`. A caller needs to tell "an operator
 * turned AI off" from "this account is out of quota" from "there is no such
 * prompt" — three things with three different remedies, and a single `false`
 * would make all of them "AI is broken".
 *
 * ## It blocks, and the caller owns the timeout budget
 *
 * `run()` waits on a provider, bounded by `ai.timeout_ms` — sixty seconds by
 * default, because a frontier model answering a long prompt genuinely takes
 * tens of seconds. **That makes it unsuitable for a synchronous HTTP handler**
 * without a shorter caller-side bound: an API replica holding a request open
 * for a minute is a replica not serving anything else.
 *
 * There is no queued variant here, and that is deliberate rather than an
 * omission: P27 ships no product feature, so there is no consumer to design one
 * against, and a queue built with no caller would fix the wrong choices about
 * where the result goes and who is told. P84 owns it. PRD §12.
 */

import type {
  AiCapability,
  AiRefusalReason,
  AiUsage,
  CurrencyCode,
  PiiRedactionCounts,
} from '@jeiger/contracts';

export const AI_ENGINE = Symbol('AI_ENGINE');

/**
 * Who is asking.
 *
 * The same shape `EntitlementContext` takes, because that is what it becomes:
 * `AiService` hands it straight to `can()`. Every field is optional and their
 * absence is meaningful — an anonymous caller resolves against no plans, and a
 * geo rule the context cannot answer denies.
 */
export interface AiCallContext {
  readonly userId?: string | undefined;
  readonly audience?: 'consumer' | 'business' | 'organizer' | undefined;
  readonly roles?: readonly string[] | undefined;
  readonly country?: string | undefined;
  readonly city?: string | undefined;
  readonly ageYears?: number | undefined;
  readonly categoryIds?: readonly string[] | undefined;
}

/** What a completed call answers. */
export interface AiRunResult {
  readonly text: string;
  readonly promptKey: string;
  readonly promptVersion: number;
  readonly model: string;
  readonly provider: string;
  readonly usage: AiUsage;
  /** Micro-units of `currency`. Zero for a model with no price entry. */
  readonly costMicros: number;
  readonly currency: CurrencyCode;
  readonly latencyMs: number;
  /** Counts of what the scrubber removed on the way out — never what. */
  readonly redactions: PiiRedactionCounts;
}

/** A vector per input, in the order the inputs were given. */
export interface AiEmbedResult {
  readonly vectors: readonly (readonly number[])[];
  readonly model: string;
  readonly provider: string;
  readonly usage: AiUsage;
  readonly costMicros: number;
  readonly currency: CurrencyCode;
}

/** What a completed transcription answers. Silence is an empty string. */
export interface AiTranscribeResult {
  readonly text: string;
  readonly model: string;
  readonly provider: string;
  readonly usage: AiUsage;
  readonly costMicros: number;
  readonly currency: CurrencyCode;
}

/**
 * The entitlement gate on a call that has no prompt row to carry one.
 *
 * `run()` reads its key off `ai_prompts.feature_key` and therefore always has
 * one. `embed()` and `transcribe()` do not, so the caller names it — and
 * **`null` is a real answer**, not a way round the gate.
 *
 * P83a's rule, now in the engine: a feature key is how a **plan** gates a
 * call, and §29's matrix sells no tier of semantic search, natural-language
 * search or voice search. Naming a key for them would not restrict anything;
 * it would refuse **every** account at `can()`'s `plan` step, including the
 * paying ones, because no plan grants a key no plan sells. And the indexer
 * embeds with no account at all, so there are no plans to resolve against in
 * the first place.
 *
 * What gates a `null` call instead: `ai.enabled`, and whether a provider for
 * the capability is configured. **There is no daily cap on these two methods** —
 * `ai_prompts.daily_limit` is a property of a prompt row and they have none, so
 * a call is recorded in `ai_usage_daily` and never refused by it. For a call a
 * *person* triggers the bound is therefore on the route, where a reviewer can
 * check it: the session requirement and the throttle bucket. For the indexer it
 * is the corpus, which is finite, and the fingerprint that stops it re-embedding
 * what has not changed.
 */
export type AiGateKey = string | null;

/**
 * Every refusal, with the gate that refused named.
 *
 * `denyReason` is `can()`'s own six-step reason and is present only when
 * `reason` is `not_entitled` — so a client can render an upgrade prompt for
 * `plan` and a "not in your country" for `geo` without this module inventing a
 * second vocabulary for the same thing.
 */
export class AiRefusedError extends Error {
  constructor(
    readonly reason: AiRefusalReason,
    message: string,
    readonly denyReason: string | null = null,
  ) {
    super(message);
    this.name = 'AiRefusedError';
  }
}

export interface AiEnginePort {
  /**
   * Render a registered prompt, run it, record what it cost.
   *
   * The generic entry point the P27 prompt names. Everything a call needs —
   * which model, which provider, which guardrails, which `can()` key, which
   * daily limit — comes from the `ai_prompts` row, so a caller supplies a key,
   * its variables and who is asking.
   *
   * @throws AiRefusedError for every gate, including a provider error.
   */
  run(
    promptKey: string,
    variables: Readonly<Record<string, string>>,
    context: AiCallContext,
  ): Promise<AiRunResult>;

  /**
   * Embed text (PDD §11: "embeddings generated through the `ai` module provider
   * abstraction").
   *
   * Takes no prompt key, because an embedding has no template — it is the raw
   * text that is embedded. The gate is therefore the feature key the caller
   * names, and `ai.enabled` above it.
   *
   * P83b's caller is the indexer, which embeds documents with **no account at
   * all** — which is why `context.userId` may be absent, the usage row carries
   * a null account, and `featureKey` is `null`. See `AiGateKey` for why that
   * is the honest answer rather than a hole.
   *
   * @param dimension Shorten the vector, where the vendor offers it. P83b
   * passes `search.vector.dimension`, so the mapping and the model agree about
   * a width the *administrator* chose rather than whichever one a model
   * happens to default to.
   */
  embed(
    input: readonly string[],
    featureKey: AiGateKey,
    context: AiCallContext,
    dimension?: number,
  ): Promise<AiEmbedResult>;

  /**
   * Turn speech into text (`SRCH-2`'s voice search; the receptionist's ear
   * later).
   *
   * Like `embed`, it has no prompt row — there is no template to render, only
   * bytes to hand over — so the gate is `ai.enabled`, the configured provider
   * and whatever the *route* asserts. P83b passes `null`, and the controller
   * carries the session requirement and the throttle bucket that stand in for
   * a capability nobody sells.
   *
   * The audio is **never stored**. It is a request body on its way to a vendor
   * and back as a string; a recording of somebody's voice is the most personal
   * thing this module ever handles, and the safest place to keep it is nowhere.
   *
   * @throws AiRefusedError for every gate, including a provider error.
   */
  transcribe(
    audio: Buffer,
    mimeType: string,
    featureKey: AiGateKey,
    context: AiCallContext,
    options?: { readonly language?: string | undefined; readonly timeoutMs?: number | undefined },
  ): Promise<AiTranscribeResult>;

  /** Whether AI is on at all — the one question a caller can ask cheaply. */
  isEnabled(): Promise<boolean>;

  /** Which capabilities this deployment can actually serve, and why not. */
  capabilities(): Promise<readonly { capability: AiCapability; available: boolean }[]>;
}
