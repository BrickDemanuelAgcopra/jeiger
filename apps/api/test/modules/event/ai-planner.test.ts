/**
 * P84a · feature map §33's AI event planner — a mocked-provider test, a quota
 * test, and the kill switch.
 *
 * The claims worth the wiring cost are the three the design turns on:
 *
 * 1. **An invented venue or product is dropped.** A model asked to pick from a
 *    list will occasionally name something that was not on it, and a
 *    suggestion with no row behind it reads exactly like a real one — the
 *    organizer finds out by clicking.
 * 2. **A split that does not fit is dropped whole.** Not snapped to the
 *    nearest legal step, and not trimmed to the parties that did resolve: a
 *    partial split is a set of percentages that no longer adds up to anybody's
 *    hundred.
 * 3. **Nothing about a person reaches the model.** The parties are `organizer`
 *    and `G1`; a participant's name is in the contact vault.
 */

import { beforeEach, describe, expect, it } from 'vitest';

import { AiService } from '../../../src/modules/ai/ai.service.js';
import { GuardrailsService } from '../../../src/modules/ai/guardrails/guardrails.service.js';
import { EventPlannerService } from '../../../src/modules/event/ai/event-planner.service.js';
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
import { EVENT, eventRow, ORGANIZER } from './support/event-fakes.js';
import { openIntegrationGate } from '../../support/integration-gate.js';

const VENUE = 'bbbbbbbb-8484-4848-8484-848484848484';
const PRODUCT = 'cccccccc-8484-4848-8484-848484848484';
const GUEST = 'dddddddd-8484-4848-8484-848484848484';

/** What an administrator writes for `event.ai_plan_prompt_key`. */
const PLAN_ROW = promptRow({
  key: 'event.plan',
  featureKey: 'event.ai_generate',
  template:
    '{{prompt}} for {{title}}. Venues:\n{{venues}}\nProducts:\n{{products}}\n' +
    'Parties: {{parties}} ({{partyCount}}). Steps: {{pctSteps}}.',
});

/** A well-formed answer: one real venue, one real product, a legal split. */
const GOOD_PLAN = JSON.stringify({
  venue: 'V1',
  venueWhy: 'Big enough for six and does a set menu.',
  products: ['P1'],
  productsWhy: 'The set menu is the Theme.',
  split: [
    { party: 'organizer', pct: 50 },
    { party: 'G1', pct: 50 },
  ],
  splitWhy: 'Down the middle.',
});

describe('EventPlannerService', () => {
  let provider: FakeAiProvider;
  let entitlements: FakeEntitlements;
  let config: FakeConfigStore;
  let flagOn: boolean;

  /*
   * The event carries a category on purpose. `TAX-1` is one table with a
   * `kind` discriminator, so this id is a `kind: 'event'` row — and the venue
   * index filters on **business** categories while the product feed filters on
   * **product** ones. Passing it to either would match nothing, silently, and
   * the section would never appear. The queries below assert it is not passed.
   */
  const EVENT_CATEGORY = 'eeeeeeee-8484-4848-8484-848484848484';
  const access = {
    loadEditable: async (): Promise<unknown> =>
      eventRow({
        id: EVENT,
        organizerUserId: ORGANIZER,
        locationId: null,
        categoryId: EVENT_CATEGORY,
      }),
  };
  const store = {
    participantsFor: async (): Promise<unknown[]> => [{ id: GUEST, name: 'Marta Kowalska' }],
  };
  const scope = { forLocation: async (): Promise<Record<string, never>> => ({}) };
  const venues = {
    bookingProfile: async (id: string) => ({ id, name: 'The Ivy', bookable: true }),
  };
  let venueQueries: Record<string, unknown>[];
  let productQueries: Record<string, unknown>[];
  const venueIndex = {
    find: async (query: Record<string, unknown>): Promise<string[]> => {
      venueQueries.push(query);
      return [VENUE];
    },
  };
  const products = {
    candidates: async (query: Record<string, unknown>): Promise<unknown[]> => {
      productQueries.push(query);
      return [{ productId: PRODUCT }];
    },
    cards: async (): Promise<Map<string, unknown>> =>
      new Map([[PRODUCT, { productId: PRODUCT, name: 'Sunday set menu' }]]),
  };

  const build = (answer = GOOD_PLAN): EventPlannerService => {
    provider = new FakeAiProvider({ answer });
    return new EventPlannerService(
      access as never,
      store as never,
      config as never,
      scope as never,
      { isOn: async (): Promise<boolean> => flagOn } as never,
      venues as never,
      { get: async (): Promise<never> => ({}) as never } as never,
      new AiService(
        new FakePromptStore([PLAN_ROW]) as never,
        new FakeProviderRegistry(provider) as never,
        new GuardrailsService(),
        new FakeUsageService() as never,
        config as never,
        entitlements as never,
        openIntegrationGate(),
      ),
      venueIndex as never,
      products as never,
    );
  };

  beforeEach(() => {
    flagOn = true;
    venueQueries = [];
    productQueries = [];
    entitlements = new FakeEntitlements();
    config = new FakeConfigStore({ 'ai.model_pricing': {} });
  });

  /* ------------------------------------------------- the mocked provider */

  it('resolves every pick back to the row it was offered', async () => {
    const plan = await build().plan(ALICE, EVENT, 'somewhere for a roast');

    expect(plan.venue).toEqual({
      businessId: VENUE,
      name: 'The Ivy',
      why: 'Big enough for six and does a set menu.',
    });
    expect(plan.products).toEqual([
      { productId: PRODUCT, name: 'Sunday set menu', why: 'The set menu is the Theme.' },
    ]);
    expect(plan.split?.shares).toEqual([
      { party: 'organizer', pct: 50 },
      { party: GUEST, pct: 50 },
    ]);
  });

  it('never hands an event category to a business or product query', async () => {
    await build().plan(ALICE, EVENT, 'somewhere for a roast');

    // Mutation check: put `categoryId: event.categoryId` back into either
    // query and this fails — while every other test here still passes, because
    // the fakes ignore the filter. That is exactly how the bug shipped past a
    // green suite in the first draft.
    expect(venueQueries.at(0)).not.toHaveProperty('categoryId');
    expect(productQueries.at(0)).not.toHaveProperty('categoryId');
    expect(entitlements.asked).toEqual([{ featureKey: 'event.ai_generate', consume: false }]);
  });

  it('sends the model tags and never a participant’s name', async () => {
    await build().plan(ALICE, EVENT, 'somewhere for a roast');

    expect(provider.lastPrompt).toContain('G1');
    expect(provider.lastPrompt).not.toContain('Marta');
  });

  /* ----------------------------------------------- what is not on the list */

  it('drops a venue the model invented', async () => {
    const planner = build(
      JSON.stringify({ venue: 'V9', venueWhy: 'Lovely.', products: ['P1'], productsWhy: 'Yes.' }),
    );

    const plan = await planner.plan(ALICE, EVENT, 'somewhere for a roast');

    expect(plan.venue).toBeNull();
    expect(plan.products).toHaveLength(1);
  });

  it('throws when nothing the model named was on any list', async () => {
    const planner = build(
      JSON.stringify({ venue: 'V9', venueWhy: 'Lovely.', products: ['P9'], productsWhy: 'Yes.' }),
    );

    await expect(planner.plan(ALICE, EVENT, 'a roast')).rejects.toMatchObject({
      reason: 'ai_unavailable',
    });
  });

  /* --------------------------------------------------------- the split */

  it('drops a split whose percentages are not in `costshare.pct_steps`', async () => {
    const planner = build(
      JSON.stringify({
        venue: 'V1',
        venueWhy: 'Big enough.',
        split: [
          { party: 'organizer', pct: 33 },
          { party: 'G1', pct: 67 },
        ],
        splitWhy: 'Roughly by appetite.',
      }),
    );

    const plan = await planner.plan(ALICE, EVENT, 'a roast');

    // Not snapped to 30/70. That would be a different answer offered under
    // the model's name, and `previewCustomShareErrors` — the cost-share
    // form's own checker — is what decides.
    expect(plan.split).toBeNull();
    expect(plan.venue).not.toBeNull();
  });

  it('drops a split that names only some of the party', async () => {
    const planner = build(
      JSON.stringify({
        venue: 'V1',
        venueWhy: 'Big enough.',
        split: [{ party: 'organizer', pct: 100 }],
        splitWhy: 'My treat.',
      }),
    );

    expect((await planner.plan(ALICE, EVENT, 'a roast')).split).toBeNull();
  });

  /* ------------------------------------------------------------- gates */

  it('is off behind its flag, without reaching the provider', async () => {
    flagOn = false;
    const planner = build();

    await expect(planner.plan(ALICE, EVENT, 'a roast')).rejects.toMatchObject({
      reason: 'ai_unavailable',
    });
    expect(provider.callCount).toBe(0);
  });

  it('spends nothing of its own: the route holds the receipt', async () => {
    await build().plan(ALICE, EVENT, 'a roast');

    expect(entitlements.asked).toEqual([{ featureKey: 'event.ai_generate', consume: false }]);
  });

  it('is disabled by `ai.enabled`, before anything reaches the vendor', async () => {
    config.set('ai.enabled', false);
    const planner = build();

    await expect(planner.plan(ALICE, EVENT, 'a roast')).rejects.toMatchObject({
      reason: 'ai_unavailable',
    });
    expect(provider.callCount).toBe(0);
    expect(entitlements.asked).toEqual([]);
  });
});
