/**
 * P27 acceptance criterion 3: **cost accounting, against a mocked provider.**
 *
 * Two claims, and the second is the one that is easy to lose:
 *
 * 1. The arithmetic is right, in micro-units, with the division last.
 * 2. **Every call is recorded, including the ones that failed.** A provider
 *    that read a long prompt and then errored was paid for reading it, so an
 *    error that did not appear on the cost report would be a bill nobody could
 *    reconcile.
 *
 * The prices here are the shape real ones take — **micro-units of currency per
 * million tokens**, the unit vendors publish in, so `$3.00 / 1M input` is
 * `3_000_000` — and the expected figures are written out longhand rather than
 * recomputed with the function under test.
 */

import { beforeEach, describe, expect, it } from 'vitest';

import { costMicrosFor, TOKENS_PER_PRICE_UNIT } from '@jeiger/contracts';

import { AiService } from '../../../src/modules/ai/ai.service.js';
import { GuardrailsService } from '../../../src/modules/ai/guardrails/guardrails.service.js';
import { AiProviderError } from '../../../src/modules/ai/providers/ai-provider.port.js';
import {
  ALICE,
  FakeAiProvider,
  FakeConfigStore,
  FakeEntitlements,
  FakePromptStore,
  FakeProviderRegistry,
  FakeUsageService,
  pricing,
  promptRow,
} from './support/ai-fakes.js';
import { openIntegrationGate } from '../../support/integration-gate.js';

describe('the cost arithmetic', () => {
  it('divides last, so a single cheap call is not rounded to nothing', () => {
    // 1,000 input tokens at $3.00 per million:
    //   1,000 × 3,000,000 = 3,000,000,000 → ÷ 1,000,000 = 3,000 micros ($0.003).
    // Dividing first would floor 3,000,000/1,000,000 per token and lose it.
    const micros = costMicrosFor(
      { inputTokens: 1_000, outputTokens: 0 },
      { inputPerMillion: 3_000_000, outputPerMillion: 15_000_000, currency: 'USD' },
    );

    expect(micros).toBe(3_000);
  });

  it('adds the two sides at their own rates', () => {
    // Input: 1,000 × 3,000,000 / 1e6 = 3,000.
    // Output:  500 × 15,000,000 / 1e6 = 7,500. Total 10,500 micros ($0.0105).
    expect(
      costMicrosFor(
        { inputTokens: 1_000, outputTokens: 500 },
        { inputPerMillion: 3_000_000, outputPerMillion: 15_000_000, currency: 'USD' },
      ),
    ).toBe(10_500);
  });

  it('floors rather than rounds, so a total can never exceed the real bill', () => {
    // 1 token at $1.50 per million is 1.5 micro-units. Floored to 1: an
    // estimate that drifted upward over millions of calls would have JEIGER
    // reporting a cost it did not incur.
    expect(
      costMicrosFor(
        { inputTokens: 1, outputTokens: 0 },
        { inputPerMillion: 1_500_000, outputPerMillion: 0, currency: 'USD' },
      ),
    ).toBe(1);
  });

  it('costs an unpriced model zero rather than guessing', () => {
    expect(costMicrosFor({ inputTokens: 10_000, outputTokens: 5_000 }, undefined)).toBe(0);
  });

  it('prices per million, which is how every vendor publishes', () => {
    expect(TOKENS_PER_PRICE_UNIT).toBe(1_000_000);
  });
});

describe('cost accounting through a mocked provider', () => {
  let provider: FakeAiProvider;
  let prompts: FakePromptStore;
  let usage: FakeUsageService;
  let config: FakeConfigStore;

  const build = (): AiService =>
    new AiService(
      prompts as never,
      new FakeProviderRegistry(provider) as never,
      new GuardrailsService(),
      usage as never,
      config as never,
      new FakeEntitlements() as never,
      openIntegrationGate(),
    );

  beforeEach(() => {
    provider = new FakeAiProvider({ inputTokens: 1_000, outputTokens: 500 });
    prompts = new FakePromptStore([promptRow()]);
    usage = new FakeUsageService();
    config = new FakeConfigStore({
      'ai.model_pricing': pricing('test-model-1', 3_000_000, 15_000_000),
    });
  });

  it('prices the call from the tokens the provider reported', async () => {
    const result = await build().run('test.summarise', { text: 'a review' }, { userId: ALICE });

    expect(result.usage).toEqual({ inputTokens: 1_000, outputTokens: 500 });
    expect(result.costMicros).toBe(10_500);
    expect(result.currency).toBe('USD');
  });

  it('prices the model that answered, not the model that was asked for', async () => {
    // A vendor may answer a versioned alias with a dated snapshot, and the
    // price sheet names the snapshot. Pricing the requested name would silently
    // fall back to zero.
    prompts.rows = [promptRow({ model: 'test-model-1' })];

    const result = await build().run('test.summarise', { text: 'x' }, { userId: ALICE });

    expect(result.model).toBe('test-model-1');
    expect(result.costMicros).toBeGreaterThan(0);
  });

  it('records the call in the aggregate with the account that made it', async () => {
    await build().run('test.summarise', { text: 'x' }, { userId: ALICE });

    expect(usage.calls).toHaveLength(1);
    expect(usage.calls[0]).toMatchObject({
      promptKey: 'test.summarise',
      promptVersion: 1,
      capability: 'chat',
      model: 'test-model-1',
      userId: ALICE,
      costMicros: 10_500,
      currency: 'USD',
    });
    expect(usage.calls[0]?.error).toBeUndefined();
  });

  it('records a call with no account for a platform-initiated one', async () => {
    // P83's indexer embeds a corpus with nobody logged in.
    await build().embed(['a document'], 'ai.assistant', {});

    expect(usage.calls[0]).toMatchObject({ promptKey: 'embed', userId: null });
  });

  it('costs zero when the model has no price, and still counts the call', async () => {
    // The state of every fresh deployment: `ai.model_pricing` has no default.
    config.set('ai.model_pricing', {});

    const result = await build().run('test.summarise', { text: 'x' }, { userId: ALICE });

    expect(result.costMicros).toBe(0);
    expect(usage.calls).toHaveLength(1);
    expect(usage.calls[0]?.usage).toEqual({ inputTokens: 1_000, outputTokens: 500 });
  });

  it('records a failed call, because the tokens were still spent', async () => {
    provider = new FakeAiProvider({
      failWith: new AiProviderError('openai', 'chat', 'upstream exploded', 500),
    });

    await expect(
      build().run('test.summarise', { text: 'x' }, { userId: ALICE }),
    ).rejects.toMatchObject({ reason: 'provider_error' });

    expect(usage.calls).toHaveLength(1);
    // The status is part of the code, because "the vendor 429'd us" and "the
    // vendor 500'd" are different operational problems.
    expect(usage.calls[0]).toMatchObject({ promptKey: 'test.summarise', error: 'provider_500' });
    // A refusal is a different thing: nothing reached a provider then.
    expect(usage.refusals).toEqual([]);
  });

  it('never puts a vendor message into the recorded error code', async () => {
    // A vendor's message can quote a fragment of the prompt, and this string
    // lands in `analytics_events` — which the whole logging design exists to
    // keep free of user content.
    provider = new FakeAiProvider({
      failWith: new Error('Bad request: your prompt contained "alice@example.com"'),
    });

    await expect(build().run('test.summarise', { text: 'x' }, { userId: ALICE })).rejects.toThrow();

    const recorded = usage.calls[0]?.error ?? '';
    expect(recorded).not.toContain('alice@example.com');
    expect(recorded).toMatch(/^[a-z_]+$/);
  });

  it('records zero tokens for a failure rather than guessing', async () => {
    provider = new FakeAiProvider({ failWith: new Error('timeout') });

    await expect(build().run('test.summarise', { text: 'x' }, { userId: ALICE })).rejects.toThrow();

    expect(usage.calls[0]?.usage).toEqual({ inputTokens: 0, outputTokens: 0 });
    expect(usage.calls[0]?.costMicros).toBe(0);
  });

  it('measures latency and carries it onto the record', async () => {
    const result = await build().run('test.summarise', { text: 'x' }, { userId: ALICE });

    expect(result.latencyMs).toBeGreaterThanOrEqual(0);
    expect(usage.calls[0]?.latencyMs).toBe(result.latencyMs);
  });
});
