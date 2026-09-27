/**
 * P84a · `EVT-3`'s AI generation, and the acceptance criterion this task's
 * line states: **a mocked-provider test and a quota test for each feature,
 * and the kill switch disables all.**
 *
 * The provider is mocked through the real `AiService`, not through a fake
 * engine, because two of the three claims below are about the *engine's*
 * behaviour under the drafter's options — how many units `can()` is asked to
 * spend, and whether anything reaches the vendor. A fake port would assert
 * against the fake.
 *
 * **The quota claim is the one worth stating in full.** `POST /events/ai-generate`
 * carries `@Requires('event.ai_generate')`, which is a quota §29 sells, so
 * `RequiresGuard` has already spent one unit before the drafter runs. If the
 * engine spent a second, an organizer's monthly allowance would fall by two
 * per generation and by one per *failed* generation, because
 * `EntitlementInterceptor` releases the guard's receipt and knows nothing
 * about the engine's.
 */

import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { AiService } from '../../../src/modules/ai/ai.service.js';
import { GuardrailsService } from '../../../src/modules/ai/guardrails/guardrails.service.js';
import { AiEventDrafter } from '../../../src/modules/event/ai/ai-event-drafter.js';
import { EventRejectedError } from '../../../src/modules/event/event-errors.js';
import {
  ALICE,
  FakeAiProvider,
  FakeConfigStore,
  FakeEntitlements,
  FakePromptStore,
  FakeProviderRegistry,
  FakeUsageService,
  promptRow,
} from '../ai/support/ai-fakes.js';
import { openIntegrationGate } from '../../support/integration-gate.js';

const DRAFT = JSON.stringify({
  title: 'Sunday roast at The Ivy',
  description: 'A long lunch, a short walk and nowhere to be afterwards.',
});

/**
 * The row an administrator writes for `event.ai_draft_prompt_key`.
 *
 * The template names all three variables the drafter supplies, because
 * `renderPromptTemplate` **throws** on a missing one — a hole in a prompt
 * produces a plausible answer to the wrong question, so the engine refuses
 * rather than rendering it empty. That is also what makes "tells the model
 * the limits" assertable: the numbers are only in the prompt if the template
 * asked for them.
 */
function draftPrompt(answer = DRAFT) {
  return {
    answer,
    row: promptRow({
      key: 'event.draft',
      featureKey: 'event.ai_generate',
      template:
        'Draft an event from: {{prompt}}. Title at most {{titleMaxLength}} characters, ' +
        'description at most {{descriptionMaxLength}}. Answer JSON.',
    }),
  };
}

describe('AiEventDrafter', () => {
  let provider: FakeAiProvider;
  let entitlements: FakeEntitlements;
  let config: FakeConfigStore;
  let drafter: AiEventDrafter;

  const build = (answer = DRAFT): AiEventDrafter => {
    const fixture = draftPrompt(answer);
    provider = new FakeAiProvider({ answer: fixture.answer });
    return new AiEventDrafter(
      config as never,
      new AiService(
        new FakePromptStore([fixture.row]) as never,
        new FakeProviderRegistry(provider) as never,
        new GuardrailsService(),
        new FakeUsageService() as never,
        config as never,
        entitlements as never,
        openIntegrationGate(),
      ),
    );
  };

  beforeEach(() => {
    entitlements = new FakeEntitlements();
    config = new FakeConfigStore({ 'ai.model_pricing': {} });
    drafter = build();
  });

  /* ------------------------------------------------- the mocked provider */

  it('answers the two fields the form is filled from', async () => {
    const draft = await drafter.draft({ prompt: 'a roast dinner', userId: ALICE });

    expect(draft).toEqual({
      title: 'Sunday roast at The Ivy',
      description: 'A long lunch, a short walk and nowhere to be afterwards.',
    });
  });

  it('tells the model the limits this deployment saves', async () => {
    config.set('event.title_max_length', 40);
    config.set('event.description_max_length', 900);
    drafter = build();

    await drafter.draft({ prompt: 'a roast dinner', userId: ALICE });

    // Sent, not only enforced. A model told nothing writes past a limit an
    // administrator lowered, and the form is then filled with a 400.
    expect(provider.lastPrompt).toContain('40');
    expect(provider.lastPrompt).toContain('900');
  });

  it('bounds the provider call well below `ai.timeout_ms`', async () => {
    // The service measures the bound it has left off the clock; frozen, the
    // figure is the bound itself rather than the bound less a loaded machine's
    // millisecond (a 19 999 found at TASK-096).
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now());
    onTestFinished(() => clock.mockRestore());
    await drafter.draft({ prompt: 'a roast dinner', userId: ALICE });

    expect(provider.chatRequests.at(-1)?.timeoutMs).toBe(10_000);
  });

  /* ------------------------------------------------------- every refusal */

  it('throws rather than answering an empty draft when the model writes prose', async () => {
    drafter = build('Sure! Here is a lovely event for you.');

    await expect(drafter.draft({ prompt: 'a roast dinner', userId: ALICE })).rejects.toMatchObject({
      reason: 'ai_unavailable',
    });
  });

  it('throws when the draft is longer than this deployment will save', async () => {
    config.set('event.title_max_length', 10);
    drafter = build();

    // Nothing is truncated: a title cut at ten characters would go out under
    // the model's name, and the organizer never typed it.
    await expect(drafter.draft({ prompt: 'a roast dinner', userId: ALICE })).rejects.toThrow(
      EventRejectedError,
    );
  });

  it('throws when no prompt is registered, and never reaches the provider', async () => {
    config.set('event.ai_draft_prompt_key', 'event.nobody_wrote_this');

    await expect(drafter.draft({ prompt: 'a roast dinner', userId: ALICE })).rejects.toMatchObject({
      reason: 'ai_unavailable',
    });
    expect(provider.callCount).toBe(0);
  });

  it('throws when there is no engine at all (the indexer composition root)', async () => {
    const headless = new AiEventDrafter(config as never, null);

    await expect(headless.draft({ prompt: 'a roast dinner', userId: ALICE })).rejects.toMatchObject(
      { reason: 'ai_unavailable' },
    );
  });

  /* --------------------------------------------------------- the quota */

  it('spends nothing of its own: the route holds the receipt', async () => {
    await drafter.draft({ prompt: 'a roast dinner', userId: ALICE });

    // Asked — the flag, the region, the mode and the plan still decide — but
    // not spent. `RequiresGuard` already charged the generation and
    // `EntitlementInterceptor` is what releases it.
    expect(entitlements.asked).toEqual([{ featureKey: 'event.ai_generate', consume: false }]);
  });

  it('carries `can()`’s own refusal through as unavailable', async () => {
    entitlements.deny('plan');

    await expect(drafter.draft({ prompt: 'a roast dinner', userId: ALICE })).rejects.toMatchObject({
      reason: 'ai_unavailable',
    });
    expect(provider.callCount).toBe(0);
  });

  /* ---------------------------------------------------- the kill switch */

  it('is disabled by `ai.enabled`, before anything reaches the vendor', async () => {
    config.set('ai.enabled', false);

    await expect(drafter.draft({ prompt: 'a roast dinner', userId: ALICE })).rejects.toMatchObject({
      reason: 'ai_unavailable',
    });
    expect(provider.callCount).toBe(0);
    expect(entitlements.asked).toEqual([]);
  });
});
