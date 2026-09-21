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
 *
 * ## `vision()` is `run()` with pixels, and P84c owns its shape
 *
 * PDD §4 named vision from the start and P27 left it half-built: all three
 * adapters accept `images` on `chat` and `AiService` never sent any, so the
 * capability was reachable by nobody. P84c's Best Photo is its first caller and
 * P85's detectors want the identical thing, so the shape is settled here rather
 * than twice.
 *
 * It is deliberately **not** a third gateless method beside `embed` and
 * `transcribe`. A vision call is a *prompt* — "which of these is the best
 * profile photo, and why" — so it has a template to render, guardrails to
 * apply, a daily limit and a `feature_key`, which is everything `run()`'s four
 * gates already are. What it adds is the images, a ceiling on how many
 * (`ai.max_images_per_call`) and the one rule a pixel cannot be given: the
 * scrubber reads text, so **nothing about an image is redactable** and the
 * decision about what a model may be shown belongs wholly to the caller.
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

/**
 * One image a vision prompt is grounded in (P84c).
 *
 * **Bytes, not a URL.** A URL would make the vendor fetch it, which turns a
 * private object into one reachable by whoever holds the link and puts JEIGER's
 * signed-URL policy in a third party's retry loop. The adapters have taken
 * bytes since P27 for that reason; this is the first thing to hand them any.
 *
 * **Order is the identity.** There is no id and no tag here, because a tag the
 * model can cite has to be in the *prompt text* — "the images below are, in
 * order, I1…In" — and a second copy of it on the wire would be a second place
 * for the two to disagree. `AiService` passes the array to the adapter in the
 * order it was given and does nothing else with it.
 */
export interface AiVisionImage {
  readonly data: Buffer;
  /** `image/png`, `image/jpeg` or `image/webp`. An adapter drops what it cannot send. */
  readonly mimeType: string;
}

/*
 * It is structurally `AiImage` from `providers/ai-provider.port.ts`, and it is
 * declared separately on purpose: a caller injects `AI_ENGINE` and must not
 * learn that a provider port exists, which is the same reason `AiRunResult`
 * restates the usage shape rather than re-exporting the adapter's.
 */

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
   * Run a registered **vision** prompt over images (P84c · `PROF-4`, and P85's
   * detectors).
   *
   * `run()` with pixels: the same four gates in the same order, the same
   * guardrails over the rendered text, the same usage row. Three things differ,
   * and each is a decision rather than a detail.
   *
   * **The row's `capability` must be `vision`.** A key that resolves to a
   * `chat` row refuses `unknown_prompt`, because "no vision prompt is
   * registered under that key" is exactly true and the remedy is to write one.
   * Resolving it anyway would send a deployment's images to whichever vendor it
   * picked for *chat*, which is a data-processing decision made by a typo.
   *
   * **`ai.max_images_per_call` is a ceiling the caller may lower and never
   * raise** — `timeoutMs`'s rule and `min(token_limit, ai.max_input_tokens)`'s.
   * Images are the whole cost of a vision call, so an operator's number has to
   * win over a module's.
   *
   * **Nothing about an image is scrubbed.** `scrubPii` reads text; a face, a
   * street sign or a screenshot of an inbox is not something a regex removes.
   * So what a model may be shown is settled entirely by the caller, and the two
   * callers this port has both send a person their *own* pictures.
   *
   * @throws AiRefusedError for every gate, including a provider error.
   */
  vision(
    promptKey: string,
    variables: Readonly<Record<string, string>>,
    images: readonly AiVisionImage[],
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
