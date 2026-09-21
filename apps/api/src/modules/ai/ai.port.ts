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
 * **P84a gave `run()` that bound** (`options.timeoutMs`), which is what P27's
 * header was missing rather than a queue. Every caller before it raced the
 * promise against a `setTimeout` of its own, which answers the caller but
 * leaves the vendor call running and being billed for; a bound the engine
 * passes to the adapter actually abandons it. The rule is `transcribe`'s: a
 * caller may lower `ai.timeout_ms` and never raise it.
 *
 * **There is still no queued variant, and P84b is why there may never need to
 * be one.** P84a's three callers are a person waiting on a draft, so a queue
 * would have had to answer "where does the result go and who is told" for a
 * case whose answer is "back to the form they are looking at". P84b's two
 * callers genuinely are asynchronous and answered it without touching this
 * port: they are **BullMQ jobs that call `run()` themselves**, so the result
 * goes into a column and nobody is told — and they get retries, a dead-letter
 * queue and a queue of their own for free. PRD §12 q112.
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

/**
 * What a caller may say about a `run()` beyond the prompt and its variables.
 *
 * Both fields exist because a *synchronous HTTP handler* is the first caller
 * shape P27 never had, and neither is a way round a gate.
 */
export interface AiRunOptions {
  /**
   * Abandon the provider call after this long. Lowers `ai.timeout_ms` and
   * never raises it — `transcribe`'s rule, and the shape
   * `min(ai_prompts.token_limit, ai.max_input_tokens)` states for input size.
   */
  readonly timeoutMs?: number | undefined;
  /**
   * Whether `can()` should **spend** the prompt's quota, default `true`.
   *
   * `false` is for the one caller shape where it would otherwise be spent
   * twice: a route carrying `@Requires('<the same key>')` has already been
   * charged by `RequiresGuard`, and `EntitlementInterceptor` releases **that**
   * receipt — and only that one — when the handler throws. A prompt row whose
   * `feature_key` is that key would charge a second unit here that nothing
   * ever gives back, so an organizer's monthly allowance would fall by two per
   * generation and by one per *failed* generation.
   *
   * It is not an ungating. `can()` still runs and still refuses at flag, geo,
   * mode, plan, role and quota — this only says who holds the receipt. A
   * caller that does **not** gate its route must leave it alone.
   */
  readonly consume?: boolean | undefined;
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
 * `embed()` and `transcribe()` have no prompt row, so the caller names the
 * key — and **`null` is a real answer**, not a way round the gate. **Since
 * P84b `run()` can answer `null` too**, because `ai_prompts.feature_key`
 * became nullable: a business digest and a lead summary are written by
 * `api-worker` with no account in the request, so there is no plan to resolve
 * against at all.
 *
 * P83a's rule, now in the engine: a feature key is how a **plan** gates a
 * call, and §29's matrix sells no tier of semantic search, natural-language
 * search, voice search, a business summary or a lead summary. Naming a key for
 * any of them would not restrict anything; it would refuse **every** account at
 * `can()`'s `plan` step, including the paying ones, because no plan grants a
 * key no plan sells. And the indexer embeds — and the two P84b jobs run — with
 * no account at all, so there are no plans to resolve against in the first
 * place.
 *
 * What gates a `null` call instead: `ai.enabled`, and whether a provider for
 * the capability is configured. For `embed` and `transcribe` that is the whole
 * list — **`ai_prompts.daily_limit` is a property of a prompt row and they have
 * none**, so a call is recorded in `ai_usage_daily` and never refused by it,
 * and the bound is the route (a session requirement and a throttle bucket) or,
 * for the indexer, the corpus and the fingerprint that stops it re-embedding
 * what has not changed. A **null-keyed `run()` does have that limit**, and for
 * an unattended caller it is counted against one shared bucket per prompt —
 * which makes it the real cost ceiling rather than a second-order one.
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
   * **The row's `feature_key` may be `null`** (P84b), in which case `can()` is
   * not asked at all and the gate is `ai.enabled`, the registry, `active`,
   * `daily_limit` and whatever the caller checked before it got here. See
   * {@link AiGateKey} for why that is the honest answer for a prompt that runs
   * for nobody rather than a hole.
   *
   * @param options `timeoutMs` bounds the provider call below `ai.timeout_ms`;
   * `consume: false` says the caller's own route already spent the quota. See
   * `AiRunOptions` for why each exists.
   * @throws AiRefusedError for every gate, including a provider error.
   */
  run(
    promptKey: string,
    variables: Readonly<Record<string, string>>,
    context: AiCallContext,
    options?: AiRunOptions,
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
