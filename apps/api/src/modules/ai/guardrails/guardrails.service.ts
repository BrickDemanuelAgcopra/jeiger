/**
 * The guardrails the P27 prompt names: "input/output filters, PII scrubbing,
 * max tokens" (`AI-1`, feature map §33).
 *
 * Four checks, in the order that makes each one cheap:
 *
 * 1. **Scrub** the rendered prompt, per the prompt's own `scrubPii` set.
 * 2. **Filter** it against `denyInput` — on the *scrubbed* text, so a rule
 *    cannot accidentally match a placeholder.
 * 3. **Bound** it: refuse anything past `token_limit` / `ai.max_input_tokens`
 *    before a provider is paid to read it.
 * 4. **Filter the answer** against `denyOutput`.
 *
 * ## Token counting is an estimate, and it is the safe kind of wrong
 *
 * There is no tokeniser here. Every vendor's differs, `tiktoken` is a native
 * dependency that would have to be built per architecture, and the three
 * tokenisers disagree with each other anyway — so a shared count would be
 * accurate for at most one provider.
 *
 * What this uses is a **conservative character ratio**: it over-estimates, so
 * the ceiling refuses slightly earlier than a real tokeniser would. That is the
 * direction that cannot produce a surprise bill. The provider's own reported
 * usage is what the cost accounting uses — this estimate never reaches a
 * `ai_usage_daily` row.
 *
 * ## `denyInput` is a break-glass, not a jailbreak detector
 *
 * A substring list catches "a caller is interpolating something it should not"
 * and nothing subtler. Real prompt-injection defence needs a model and is P85's
 * work; claiming this is that would be a false assurance, which is the one
 * thing a security control must never give. PRD §12.
 */

import { Injectable } from '@nestjs/common';
import {
  scrubPii,
  totalRedactions,
  type AiGuardrails,
  type PiiRedactionCounts,
} from '@jeiger/contracts';

/**
 * Characters per token, rounded **down** so the token estimate rounds up.
 *
 * English prose runs about four characters per token across all three vendors'
 * tokenisers; three is the conservative floor that also covers code, CJK and
 * heavily punctuated text — the inputs where a four-to-one assumption would
 * under-count by the most.
 */
const CHARS_PER_TOKEN = 3;

/** What a caller learns about the prompt that was actually sent. */
export interface GuardedInput {
  /** The text to send. Scrubbed, if the prompt asked for it. */
  readonly text: string;
  /** Counts only — never what was found. */
  readonly redactions: PiiRedactionCounts;
  readonly estimatedTokens: number;
}

/** A guardrail refused. `phase` says which side of the call it was. */
export class GuardrailViolationError extends Error {
  constructor(
    readonly phase: 'input' | 'output',
    readonly rule: 'deny' | 'too_long',
    message: string,
  ) {
    super(message);
    this.name = 'GuardrailViolationError';
  }
}

@Injectable()
export class GuardrailsService {
  /**
   * Prepare a rendered prompt for sending.
   *
   * @param maxInputTokens The effective ceiling — the prompt's `token_limit`
   * if it states one, otherwise `ai.max_input_tokens`. Resolved by the caller,
   * because this service reads no configuration: it is pure enough to test
   * without one, and the precedence belongs where the prompt row is loaded.
   */
  prepareInput(text: string, guardrails: AiGuardrails, maxInputTokens: number): GuardedInput {
    // 1 — scrub. An empty `scrubPii` list means "scrub nothing", which is a
    // legitimate configuration and not an unset one.
    const scrubbed =
      guardrails.scrubPii.length === 0
        ? { text, redactions: {} as PiiRedactionCounts }
        : scrubPii(text, { kinds: guardrails.scrubPii });

    // 2 — filter, on the scrubbed text so a rule cannot match a placeholder.
    const matched = guardrails.denyInput.find((needle) => scrubbed.text.includes(needle));
    if (matched !== undefined) {
      // The matched text is **not** in the message. A refusal that quoted the
      // rule back would put the forbidden string into an error log, which is
      // where it is least wanted.
      throw new GuardrailViolationError(
        'input',
        'deny',
        'The rendered prompt matched an input guardrail.',
      );
    }

    // 3 — bound, before a provider is paid to read it.
    const estimatedTokens = estimateTokens(scrubbed.text);
    if (estimatedTokens > maxInputTokens) {
      throw new GuardrailViolationError(
        'input',
        'too_long',
        `The rendered prompt is about ${estimatedTokens} tokens, past the ${maxInputTokens} allowed.`,
      );
    }

    return { text: scrubbed.text, redactions: scrubbed.redactions, estimatedTokens };
  }

  /**
   * Check an answer before it is handed back.
   *
   * Output is **not** scrubbed. A model's answer is JEIGER's to show its own
   * user, and redacting an address out of a summary of that user's own data
   * would be the feature quietly failing. What output filtering is for is the
   * narrow case of a model echoing something a `denyOutput` rule names.
   */
  checkOutput(text: string, guardrails: AiGuardrails): void {
    const matched = guardrails.denyOutput.find((needle) => text.includes(needle));
    if (matched !== undefined) {
      throw new GuardrailViolationError(
        'output',
        'deny',
        'The model answer matched an output guardrail.',
      );
    }
  }

  /**
   * The output ceiling for one call.
   *
   * A prompt may lower `ai.max_output_tokens` and **never raise it**: the
   * config row is the platform's bound on what any single call can bill for,
   * and a prompt that could widen it would make that bound advisory.
   */
  outputCeiling(guardrails: AiGuardrails, configuredMax: number): number {
    const requested = guardrails.maxOutputTokens;
    if (requested == null) return configuredMax;
    return Math.min(requested, configuredMax);
  }

  /** Total redactions, for the one number a log line carries. */
  redactionCount(counts: PiiRedactionCounts): number {
    return totalRedactions(counts);
  }
}

/**
 * A deliberately conservative token estimate. See the header.
 *
 * Exported because the admin console previews a prompt's size before anybody
 * saves it, and a preview that used a different estimate from the enforcement
 * would show a template as acceptable and then refuse it.
 */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}
