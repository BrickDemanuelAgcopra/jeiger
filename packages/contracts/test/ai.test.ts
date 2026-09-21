/**
 * The AI vocabulary and its two pure functions — `AI-1` (P27 · TASK-027).
 *
 * TASK-027's third acceptance criterion, **"cost accounting test"**, in its
 * pure form: `costMicrosFor` is the arithmetic every dashboard figure is built
 * from, and it is the one place a rounding choice could quietly overstate what
 * JEIGER spent. The *service* side — that a call actually records what it cost
 * — is `test/modules/ai/cost-accounting.test.ts`.
 *
 * The template renderer is here too, because "a prompt with a hole in it
 * produces a plausible answer to the wrong question" is the failure this
 * platform can least afford to discover in production.
 */

import { describe, expect, it } from 'vitest';

import {
  AI_CAPABILITIES,
  AI_PROVIDERS,
  AI_REFUSAL_REASONS,
  AiGuardrailsSchema,
  AiModelPriceSchema,
  AiPromptInputSchema,
  AiPromptKeySchema,
  MissingPromptVariableError,
  PROVIDER_CAPABILITIES,
  TOKENS_PER_PRICE_UNIT,
  costMicrosFor,
  promptVariables,
  providerSupports,
  renderPromptTemplate,
} from '../src/ai.js';

const USD = { inputPerMillion: 3_000_000, outputPerMillion: 15_000_000, currency: 'USD' } as const;

describe('costMicrosFor', () => {
  it('prices a call at the vendor’s per-million rate', () => {
    // $3/M in, $15/M out — 1 000 in and 500 out is 3 000 + 7 500 micro-units.
    expect(costMicrosFor({ inputTokens: 1_000, outputTokens: 500 }, USD)).toBe(10_500);
  });

  it('divides last, so the rounding happens once rather than twice', () => {
    // A single token at $3/M is 3 micro-units. Dividing first would floor it to
    // zero and every small call would cost nothing.
    expect(costMicrosFor({ inputTokens: 1, outputTokens: 0 }, USD)).toBe(3);
  });

  it('floors rather than rounds, so an estimate never drifts upward', () => {
    // This is an estimate of somebody else's invoice. Rounding up over millions
    // of calls would have JEIGER reporting a cost it did not incur.
    const cheap = { inputPerMillion: 1, outputPerMillion: 1, currency: 'USD' } as const;
    expect(costMicrosFor({ inputTokens: 999_999, outputTokens: 0 }, cheap)).toBe(0);
    expect(costMicrosFor({ inputTokens: TOKENS_PER_PRICE_UNIT, outputTokens: 0 }, cheap)).toBe(1);
  });

  it('costs an unpriced model zero rather than refusing to count it', () => {
    // The call happened. A dashboard that silently omitted unpriced models
    // would understate usage without saying so; the *count* stays right and the
    // console can show which models lack a price.
    expect(costMicrosFor({ inputTokens: 10_000, outputTokens: 10_000 }, undefined)).toBe(0);
  });

  it('costs a free call nothing', () => {
    expect(costMicrosFor({ inputTokens: 0, outputTokens: 0 }, USD)).toBe(0);
  });

  it('is monotonic in both token counts', () => {
    // A property a cost figure must have: using more cannot cost less.
    let previous = 0;
    for (let tokens = 0; tokens <= 100_000; tokens += 1_137) {
      const cost = costMicrosFor({ inputTokens: tokens, outputTokens: tokens }, USD);
      expect(cost).toBeGreaterThanOrEqual(previous);
      previous = cost;
    }
  });

  it('always answers a non-negative integer', () => {
    const cost = costMicrosFor({ inputTokens: 7, outputTokens: 13 }, USD);
    expect(Number.isInteger(cost)).toBe(true);
    expect(cost).toBeGreaterThanOrEqual(0);
  });

  it('requires a currency on a price, because a bare number is not a cost', () => {
    expect(AiModelPriceSchema.safeParse({ inputPerMillion: 1, outputPerMillion: 1 }).success).toBe(
      false,
    );
  });
});

describe('the capability matrix', () => {
  it('says Anthropic answers neither embeddings nor speech', () => {
    // Read off `@anthropic-ai/sdk@0.125.0`'s own types: it exposes `messages`
    // and nothing that answers the other three. A deployment selecting it for
    // `embed` is misconfigured, and the registry says so at resolution time
    // rather than on the first search query.
    expect(providerSupports('anthropic', 'chat')).toBe(true);
    expect(providerSupports('anthropic', 'vision')).toBe(true);
    expect(providerSupports('anthropic', 'embed')).toBe(false);
    expect(providerSupports('anthropic', 'transcribe')).toBe(false);
    expect(providerSupports('anthropic', 'speak')).toBe(false);
  });

  it('covers every provider, and claims only catalogued capabilities', () => {
    for (const provider of AI_PROVIDERS) {
      const claimed = PROVIDER_CAPABILITIES[provider];
      expect(claimed, provider).toBeDefined();
      expect(claimed.length, provider).toBeGreaterThan(0);
      for (const capability of claimed) {
        expect(AI_CAPABILITIES, `${provider}/${capability}`).toContain(capability);
      }
    }
  });

  it('has at least one provider for every capability', () => {
    // Otherwise a capability is catalogued that nothing could ever answer.
    for (const capability of AI_CAPABILITIES) {
      const answering = AI_PROVIDERS.filter((provider) => providerSupports(provider, capability));
      expect(answering.length, capability).toBeGreaterThan(0);
    }
  });
});

describe('rendering a prompt', () => {
  it('substitutes every placeholder', () => {
    expect(
      renderPromptTemplate('Summarise {{body}} in {{tone}}.', { body: 'this', tone: 'brief' }),
    ).toBe('Summarise this in brief.');
  });

  it('tolerates whitespace inside the braces', () => {
    expect(renderPromptTemplate('{{ name }}', { name: 'Alice' })).toBe('Alice');
  });

  it('substitutes a repeated placeholder everywhere', () => {
    expect(renderPromptTemplate('{{x}} and {{x}}', { x: 'a' })).toBe('a and a');
  });

  it('throws rather than leaving a hole', () => {
    // A prompt with a hole in it produces a plausible answer to the wrong
    // question — worse than a failed call, because nobody finds out.
    expect(() => renderPromptTemplate('{{a}} {{b}}', { a: '1' })).toThrow(
      MissingPromptVariableError,
    );
    try {
      renderPromptTemplate('{{a}} {{b}} {{c}}', { a: '1' });
    } catch (error) {
      // Every missing name at once, not the first.
      expect((error as MissingPromptVariableError).missing).toEqual(['b', 'c']);
    }
  });

  it('treats an empty string as supplied', () => {
    // A caller that meant to pass nothing passed nothing; only `undefined` is
    // a missing variable.
    expect(renderPromptTemplate('[{{x}}]', { x: '' })).toBe('[]');
  });

  it('substitutes verbatim, because a model reads prose and not syntax', () => {
    // There is no escaping because there is no syntax to escape into. What
    // stops a value carrying an instruction is `denyInput` and, from P85, a
    // real injection detector — not an escaper that would give false assurance.
    expect(renderPromptTemplate('{{x}}', { x: '{{y}}' })).toBe('{{y}}');
  });

  it('lists a template’s variables once each, in order', () => {
    expect(promptVariables('{{b}} {{a}} {{b}}')).toEqual(['b', 'a']);
    expect(promptVariables('no placeholders')).toEqual([]);
  });
});

describe('the prompt registry’s shape', () => {
  const base = {
    capability: 'chat' as const,
    template: 'Summarise {{body}}.',
    featureKey: 'ai.assistant' as const,
  };

  it('takes a feature key, and takes none for a prompt that runs for nobody', () => {
    expect(AiPromptInputSchema.safeParse(base).success).toBe(true);

    /*
     * P84b made this optional, and the reason is the opposite of a loosening.
     * `AiService.run` asks `can()` with the row's key, and `can()` resolves
     * plans against an *account*; a business digest and a lead summary are
     * written by `api-worker` with no account in the request, so a key named
     * on such a row would not restrict the feature — it would refuse every
     * call at `can()`'s `plan` step (q543). `AiGateKey` wrote the argument one
     * prompt earlier for `embed()`.
     */
    expect(AiPromptInputSchema.safeParse({ capability: 'chat', template: 'x' }).success).toBe(true);
    expect(
      AiPromptInputSchema.parse({ capability: 'chat', template: 'x' }).featureKey ?? null,
    ).toBe(null);
  });

  it('refuses a feature key that is not catalogued', () => {
    expect(AiPromptInputSchema.safeParse({ ...base, featureKey: 'ai.invented' }).success).toBe(
      false,
    );
  });

  it('defaults the model to null, so the central setting decides', () => {
    // A model id pinned on a prompt row is a purchasing decision frozen into
    // content; `ai.models[capability]` is where it belongs.
    const parsed = AiPromptInputSchema.parse(base);
    expect(parsed.model).toBeUndefined();
  });

  it('defaults guardrails to scrubbing nothing', () => {
    // A guardrail that turns itself on is one an administrator did not choose,
    // and the cost of being wrong is a feature that mysteriously cannot see the
    // data it was given.
    const parsed = AiPromptInputSchema.parse(base);
    expect(parsed.guardrails.scrubPii).toEqual([]);
    expect(parsed.guardrails.denyInput).toEqual([]);
  });

  it('refuses a params key no adapter understands', () => {
    // A closed set, so an administrator cannot write a vendor-specific key that
    // silently does nothing on the other two providers.
    expect(
      AiPromptInputSchema.safeParse({ ...base, params: { frequencyPenalty: 1 } }).success,
    ).toBe(false);
  });

  it('accepts a well-formed prompt key and refuses a malformed one', () => {
    for (const key of ['search.rag_answer', 'event.generate', 'assistant']) {
      expect(AiPromptKeySchema.safeParse(key).success, key).toBe(true);
    }
    for (const key of ['Search.Rag', 'search rag', 'search..rag', '1search', 'ab']) {
      expect(AiPromptKeySchema.safeParse(key).success, key).toBe(false);
    }
  });

  it('bounds a guardrail’s output ceiling', () => {
    expect(AiGuardrailsSchema.safeParse({ maxOutputTokens: 0 }).success).toBe(false);
    expect(AiGuardrailsSchema.safeParse({ maxOutputTokens: 1_000 }).success).toBe(true);
  });
});

describe('refusal reasons', () => {
  it('distinguishes the kill switch from an exhausted quota', () => {
    // A client that showed "upgrade your plan" for the first would be selling a
    // plan that would not help.
    expect(AI_REFUSAL_REASONS).toContain('disabled');
    expect(AI_REFUSAL_REASONS).toContain('not_entitled');
    expect(new Set(AI_REFUSAL_REASONS).size).toBe(AI_REFUSAL_REASONS.length);
  });
});
