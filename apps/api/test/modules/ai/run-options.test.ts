/**
 * P84a · the two things `AiEnginePort.run()` gained, and the one bug that
 * made `consume` necessary.
 *
 * `timeoutMs` is the bound P27's header said a synchronous HTTP handler needs
 * and did not provide; `consume: false` is how a caller whose *route* already
 * spent a quota stops the engine spending a second unit that nothing releases.
 *
 * The second one is worth a mutation check, and this file carries it in prose
 * because the assertion is easy to write in a way that would pass either way:
 * **delete `options.consume ?? true` from `AiService.run` and
 * "hands the quota question to the caller" must fail.** It does, because it
 * asserts the recorded `consume` flag rather than merely that the call
 * succeeded — the version of this test that asserted success passed against
 * the double-spending code.
 */

import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { AiRefusedError } from '../../../src/modules/ai/ai.port.js';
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

describe('AiService.run options', () => {
  let provider: FakeAiProvider;
  let entitlements: FakeEntitlements;
  let config: FakeConfigStore;
  let ai: AiService;

  beforeEach(() => {
    provider = new FakeAiProvider();
    entitlements = new FakeEntitlements();
    config = new FakeConfigStore({ 'ai.model_pricing': {} });
    ai = new AiService(
      new FakePromptStore([promptRow()]) as never,
      new FakeProviderRegistry(provider) as never,
      new GuardrailsService(),
      new FakeUsageService() as never,
      config as never,
      entitlements as never,
      openIntegrationGate(),
    );
  });

  /* ------------------------------------------------------------- the bound */

  it('passes the caller’s bound to the provider', async () => {
    // The service measures the bound it has left off the clock; frozen, the
    // figure is the bound itself rather than the bound less a loaded machine's
    // millisecond (a 19 999 found at TASK-096).
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now());
    onTestFinished(() => clock.mockRestore());
    await ai.run('test.summarise', { text: 'a review' }, { userId: ALICE }, { timeoutMs: 2_500 });

    expect(provider.chatRequests.at(-1)?.timeoutMs).toBe(2_500);
  });

  it('uses `ai.timeout_ms` when the caller names no bound', async () => {
    // The service measures the bound it has left off the clock; frozen, the
    // figure is the bound itself rather than the bound less a loaded machine's
    // millisecond (a 19 999 found at TASK-096).
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now());
    onTestFinished(() => clock.mockRestore());
    config.set('ai.timeout_ms', 31_000);

    await ai.run('test.summarise', { text: 'a review' }, { userId: ALICE });

    expect(provider.chatRequests.at(-1)?.timeoutMs).toBe(31_000);
  });

  it('lets a caller lower the ceiling and never raise it', async () => {
    // The service measures the bound it has left off the clock; frozen, the
    // figure is the bound itself rather than the bound less a loaded machine's
    // millisecond (a 19 999 found at TASK-096).
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now());
    onTestFinished(() => clock.mockRestore());
    // `transcribe`'s rule, and the rule `min(token_limit, max_input_tokens)`
    // already states for size: a caller may be stricter than the deployment
    // and may not overrule it. An operator who lowers `ai.timeout_ms` during
    // an incident must not be overridden by a module's own number.
    config.set('ai.timeout_ms', 5_000);

    await ai.run('test.summarise', { text: 'a review' }, { userId: ALICE }, { timeoutMs: 45_000 });

    expect(provider.chatRequests.at(-1)?.timeoutMs).toBe(5_000);
  });

  /* ------------------------------------------------------------ the receipt */

  it('spends the quota by default, which is what makes a quota key a quota', async () => {
    await ai.run('test.summarise', { text: 'a review' }, { userId: ALICE });

    expect(entitlements.asked).toEqual([{ featureKey: 'ai.assistant', consume: true }]);
  });

  it('hands the quota question to the caller with `consume: false`', async () => {
    await ai.run('test.summarise', { text: 'a review' }, { userId: ALICE }, { consume: false });

    // Still asked — this is not an ungating — but not spent. Asserting the
    // flag rather than the outcome is what makes the mutation check bite.
    expect(entitlements.asked).toEqual([{ featureKey: 'ai.assistant', consume: false }]);
  });

  it('still refuses a caller `can()` denies, whatever `consume` says', async () => {
    entitlements.deny('plan');

    await expect(
      ai.run('test.summarise', { text: 'a review' }, { userId: ALICE }, { consume: false }),
    ).rejects.toMatchObject({ reason: 'not_entitled', denyReason: 'plan' });
    expect(provider.callCount).toBe(0);
  });

  it('is still stopped by the kill switch, which is above both options', async () => {
    config.set('ai.enabled', false);

    await expect(
      ai.run(
        'test.summarise',
        { text: 'a review' },
        { userId: ALICE },
        { consume: false, timeoutMs: 100 },
      ),
    ).rejects.toThrow(AiRefusedError);
    expect(provider.callCount).toBe(0);
    expect(entitlements.asked).toEqual([]);
  });
});
