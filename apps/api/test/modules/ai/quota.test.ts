/**
 * P27 acceptance criterion 2: **a quota denial refuses the call.**
 *
 * There are two ceilings and they are different things, which is why this file
 * tests both:
 *
 * | Gate | Where it lives | What it bounds |
 * | --- | --- | --- |
 * | `can()` step 6 | the entitlement matrix, per plan | the *feature* — "how much AI does this plan include" |
 * | `ai_prompts.daily_limit` | the prompt row | *this prompt* — "however much the plan includes, not a thousand of these" |
 *
 * A plan gate alone would let one expensive prompt eat an entire allowance; a
 * prompt limit alone would be a rule no plan could relax. Both refuse before
 * the provider is reached, and a refusal is **not** counted as a call — nothing
 * was spent, and counting it would put people who were correctly told no into
 * the error rate on the cost dashboard.
 *
 * The `consume: true` assertion is the one that would be easy to get wrong: a
 * `can()` that peeked rather than spent would make `event.ai_generate` a label
 * rather than a quota, and nothing else in the system would notice.
 */

import { beforeEach, describe, expect, it } from 'vitest';

import { AiService } from '../../../src/modules/ai/ai.service.js';
import { GuardrailsService } from '../../../src/modules/ai/guardrails/guardrails.service.js';
import {
  ALICE,
  FakeAiProvider,
  FakeConfigStore,
  FakeEntitlements,
  FakePromptStore,
  FakeProviderRegistry,
  FakeUsageService,
  promptRow,
} from './support/ai-fakes.js';
import { openIntegrationGate } from '../../support/integration-gate.js';

describe('AI quotas', () => {
  let provider: FakeAiProvider;
  let prompts: FakePromptStore;
  let usage: FakeUsageService;
  let entitlements: FakeEntitlements;
  let config: FakeConfigStore;

  const build = (): AiService =>
    new AiService(
      prompts as never,
      new FakeProviderRegistry(provider) as never,
      new GuardrailsService(),
      usage as never,
      config as never,
      entitlements as never,
      openIntegrationGate(),
    );

  beforeEach(() => {
    provider = new FakeAiProvider();
    prompts = new FakePromptStore([promptRow()]);
    usage = new FakeUsageService();
    entitlements = new FakeEntitlements();
    config = new FakeConfigStore({ 'ai.model_pricing': {} });
  });

  describe('`can()` — the plan gate', () => {
    it('refuses with `not_entitled` and never reaches the provider', async () => {
      entitlements.deny('quota');

      await expect(
        build().run('test.summarise', { text: 'x' }, { userId: ALICE }),
      ).rejects.toMatchObject({ reason: 'not_entitled', denyReason: 'quota' });

      expect(provider.callCount).toBe(0);
    });

    it("carries `can()`'s own deny reason rather than inventing a second vocabulary", async () => {
      // A client renders an upgrade prompt for `plan` and "not in your country"
      // for `geo`. Collapsing both to "AI is unavailable" would make those
      // indistinguishable.
      entitlements.deny('geo');

      await expect(
        build().run('test.summarise', { text: 'x' }, { userId: ALICE }),
      ).rejects.toMatchObject({ reason: 'not_entitled', denyReason: 'geo' });
    });

    it('asks about the prompt row’s feature key, not the prompt key', async () => {
      prompts.rows = [promptRow({ featureKey: 'event.ai_generate' })];

      await build().run('test.summarise', { text: 'x' }, { userId: ALICE });

      expect(entitlements.asked).toEqual([{ featureKey: 'event.ai_generate', consume: true }]);
    });

    it('consumes the allowance rather than peeking at it', async () => {
      await build().run('test.summarise', { text: 'x' }, { userId: ALICE });

      expect(entitlements.asked[0]?.consume).toBe(true);
    });

    it('records the refusal without counting it as a call', async () => {
      entitlements.deny('plan');

      await expect(
        build().run('test.summarise', { text: 'x' }, { userId: ALICE }),
      ).rejects.toThrow();

      expect(usage.refusals).toHaveLength(1);
      expect(usage.refusals[0]).toMatchObject({ reason: 'not_entitled', denyReason: 'plan' });
      expect(usage.calls).toEqual([]);
    });
  });

  describe('`ai_prompts.daily_limit` — the per-prompt ceiling', () => {
    beforeEach(() => {
      prompts.rows = [promptRow({ dailyLimit: 3 })];
    });

    it('allows a call below the limit', async () => {
      usage.setCallsToday(2);

      await build().run('test.summarise', { text: 'x' }, { userId: ALICE });

      expect(provider.callCount).toBe(1);
    });

    it('refuses the call that would reach the limit', async () => {
      // Three used and three allowed: the fourth is refused, not the third.
      usage.setCallsToday(3);

      await expect(
        build().run('test.summarise', { text: 'x' }, { userId: ALICE }),
      ).rejects.toMatchObject({ reason: 'prompt_limit' });

      expect(provider.callCount).toBe(0);
    });

    it('is checked after `can()`, so a plan denial is reported as a plan denial', async () => {
      // Both gates would refuse. The caller is told the one with a remedy.
      usage.setCallsToday(99);
      entitlements.deny('plan');

      await expect(
        build().run('test.summarise', { text: 'x' }, { userId: ALICE }),
      ).rejects.toMatchObject({ reason: 'not_entitled' });
    });

    it('falls back to `ai.default_daily_limit` when the prompt states none', async () => {
      prompts.rows = [promptRow({ dailyLimit: null })];
      config.set('ai.default_daily_limit', 5);
      usage.setCallsToday(5);

      await expect(
        build().run('test.summarise', { text: 'x' }, { userId: ALICE }),
      ).rejects.toMatchObject({ reason: 'prompt_limit' });
    });

    it('is unlimited when neither the prompt nor the config states one', async () => {
      // `ai.default_daily_limit` is catalogued as `null`: the platform ships
      // with no opinion, and `can()` is the bound until somebody sets one.
      prompts.rows = [promptRow({ dailyLimit: null })];
      usage.setCallsToday(10_000);

      await expect(
        build().run('test.summarise', { text: 'x' }, { userId: ALICE }),
      ).resolves.toMatchObject({
        promptKey: 'test.summarise',
      });
    });

    it('does not count a refused call against the limit', async () => {
      usage.setCallsToday(3);

      await expect(
        build().run('test.summarise', { text: 'x' }, { userId: ALICE }),
      ).rejects.toThrow();

      expect(usage.calls).toEqual([]);
      expect(usage.refusals[0]).toMatchObject({ reason: 'prompt_limit' });
    });
  });
});
