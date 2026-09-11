/**
 * One interface, three vendors (`AI-1`).
 *
 * The rule CLAUDE.md states for every store client and that P26 applied to
 * Stripe: "each service depends on a narrow port rather than a driver's whole
 * surface so unit tests supply a small fake". Three SDKs expose several hundred
 * methods between them; this module uses five, and an interface that says so is
 * the difference between a unit test with a twenty-line fake and one that mocks
 * three HTTP clients.
 *
 * It buys three more things that matter here specifically:
 *
 * 1. **The vendors disagree about everything.** OpenAI wants
 *    `max_completion_tokens` and `messages`; Anthropic wants `max_tokens`, a
 *    separate `system` and content *blocks*; Google wants `contents` and a
 *    `config` object with `maxOutputTokens`. Every caller in P83–P85 and P99
 *    would otherwise carry three spellings of one idea.
 * 2. **Usage is reported in three shapes** — `prompt_tokens`, `input_tokens`,
 *    `promptTokenCount` — and the cost dashboard needs one. Normalising here is
 *    what makes `costMicrosFor` a pure function with one input shape.
 * 3. **Selection is configuration.** `ai.providers` maps a capability onto a
 *    vendor, so switching embeddings from OpenAI to Google is a config write.
 *    That is only possible if the capability has a shape the vendor does not
 *    define.
 *
 * ## An adapter answers only what its vendor offers
 *
 * `PROVIDER_CAPABILITIES` in `@jeiger/contracts` is the statement of which, read
 * off the installed types rather than from memory. Anthropic has no embeddings,
 * no transcription and no synthesis; `ProviderRegistry` refuses a deployment
 * that selects it for one of those at *resolution* time, so the failure is a
 * clear 503 from the AI module rather than a vendor error from inside a search
 * query.
 *
 * ## Nothing here retries, and nothing here streams
 *
 * **Retries** are the caller's, because an AI call is expensive and a blind
 * retry doubles a bill — the same reason `StripeClient` sets
 * `maxNetworkRetries: 0`. Every SDK is constructed with its own retries off.
 *
 * **Streaming** is absent. P27 ships no product feature, so nothing renders a
 * token at a time, and a streaming variant designed with no consumer would be
 * designed wrong — the usage accounting in particular differs (a stream reports
 * its totals in a final event, so a disconnected client bills for tokens
 * nobody read). P84 owns it when it has a screen to stream to. PRD §12.
 */

import type { AiCapability, AiProviderName, AiUsage } from '@jeiger/contracts';

export const AI_PROVIDER_ADAPTERS = Symbol('AI_PROVIDER_ADAPTERS');

/** A chat turn, in the one shape all three vendors can be given. */
export interface AiMessage {
  readonly role: 'user' | 'assistant';
  readonly content: string;
}

/** An image, for the `vision` capability. Bytes, never a URL JEIGER did not make. */
export interface AiImage {
  readonly data: Buffer;
  /** `image/png`, `image/jpeg`, `image/webp`. */
  readonly mimeType: string;
}

export interface AiChatRequest {
  readonly model: string;
  readonly messages: readonly AiMessage[];
  /** Prepended as a system instruction, however the vendor spells that. */
  readonly system?: string | undefined;
  readonly maxOutputTokens: number;
  readonly temperature?: number | undefined;
  readonly topP?: number | undefined;
  readonly stopSequences?: readonly string[] | undefined;
  /** Present for `vision`; an adapter that is asked for chat receives none. */
  readonly images?: readonly AiImage[] | undefined;
  readonly timeoutMs: number;
}

export interface AiChatResponse {
  readonly text: string;
  readonly usage: AiUsage;
  /** The model the vendor says answered — not always the one that was asked for. */
  readonly model: string;
}

export interface AiEmbedRequest {
  readonly model: string;
  readonly input: readonly string[];
  /** Some vendors let the caller shorten the vector; P83 will want this. */
  readonly dimensions?: number | undefined;
  readonly timeoutMs: number;
}

export interface AiEmbedResponse {
  /** One vector per input, in the order the inputs were given. */
  readonly vectors: readonly (readonly number[])[];
  readonly usage: AiUsage;
  readonly model: string;
}

export interface AiTranscribeRequest {
  readonly model: string;
  readonly audio: Buffer;
  /** `audio/mpeg`, `audio/wav`, `audio/webm`. Decides the filename an SDK needs. */
  readonly mimeType: string;
  /** BCP-47, when the caller knows. Improves accuracy materially. */
  readonly language?: string | undefined;
  readonly timeoutMs: number;
}

export interface AiTranscribeResponse {
  readonly text: string;
  readonly usage: AiUsage;
  readonly model: string;
}

export interface AiSpeakRequest {
  readonly model: string;
  readonly text: string;
  /** A vendor's voice id. Opaque here; the console picks from the vendor's list. */
  readonly voice: string;
  readonly timeoutMs: number;
}

export interface AiSpeakResponse {
  readonly audio: Buffer;
  readonly mimeType: string;
  readonly usage: AiUsage;
  readonly model: string;
}

/**
 * What one vendor can be asked.
 *
 * Every method is optional except `name`, `supports` and `isConfigured`: an
 * adapter implements what its vendor offers, and `supports()` is what the
 * registry consults rather than probing for a method.
 */
export interface AiProviderAdapter {
  readonly name: AiProviderName;

  /** Whether this vendor's API offers the capability at all. */
  supports(capability: AiCapability): boolean;

  /**
   * Whether *this deployment* has the vendor's key.
   *
   * The `oauth.providers` rule from P11: a provider whose secret is not
   * deployed resolves **unavailable** rather than broken, so a half-configured
   * environment fails with "no provider" rather than a 401 from a vendor.
   */
  isConfigured(): boolean;

  chat?(request: AiChatRequest): Promise<AiChatResponse>;
  embed?(request: AiEmbedRequest): Promise<AiEmbedResponse>;
  transcribe?(request: AiTranscribeRequest): Promise<AiTranscribeResponse>;
  speak?(request: AiSpeakRequest): Promise<AiSpeakResponse>;
}

/**
 * A vendor answered with an error, or did not answer.
 *
 * Wrapped for the reason `StripeCallError` is: a vendor's own error object
 * carries request ids, a `raw` payload and sometimes a fragment of the prompt,
 * and none of that belongs in a JEIGER response body or an error log. The
 * `status` is kept because it is the one field that distinguishes "your key is
 * wrong" from "you are rate limited" from "the model refused", and an operator
 * needs that.
 */
export class AiProviderError extends Error {
  constructor(
    readonly provider: AiProviderName,
    readonly operation: string,
    message: string,
    readonly status: number | null = null,
  ) {
    super(message);
    this.name = 'AiProviderError';
  }
}

/** The deployment has no usable key for this vendor. */
export class AiProviderNotConfiguredError extends Error {
  constructor(readonly provider: AiProviderName) {
    super(`No API key is deployed for the ${provider} AI provider.`);
    this.name = 'AiProviderNotConfiguredError';
  }
}

/**
 * Values `.env.example` ships so a clean checkout validates.
 *
 * Treated as absent rather than tried, for the reason `StripeClient` treats
 * `sk_test_replace_me` as absent: a request with a placeholder key returns a
 * 401 that reads like an outage, and a developer who has not been given keys
 * should see "not configured" instead.
 */
export function isPlaceholderKey(value: string | undefined): boolean {
  if (value === undefined || value.length === 0) return true;
  return /replace_me|changeme|your[-_]?key/iu.test(value);
}
