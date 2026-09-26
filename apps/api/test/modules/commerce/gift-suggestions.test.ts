/**
 * P84a · feature map §33's AI gift suggestions — a mocked-provider test, a
 * quota test, and the kill switch.
 *
 * The claim this file exists for is the privacy one: **the model is told only
 * what is publicly readable about the recipient, and can only suggest
 * products it was offered.** Both halves are asserted against the prompt the
 * fake provider actually received, because "we do not send that" is a
 * statement about a request body and nothing else can check it.
 *
 * The second claim is the shape: this answers `available: false` where the two
 * event features throw. `gift.send` is a **boolean** in §29's matrix, so the
 * route's guard spends nothing and a refusal costs the sender nothing —
 * which is exactly the condition `QaAiAnswer`'s collapse-everything shape
 * needs and the quota-gated event routes do not meet.
 */

import { beforeEach, describe, expect, it } from 'vitest';

import { AiService } from '../../../src/modules/ai/ai.service.js';
import { GuardrailsService } from '../../../src/modules/ai/guardrails/guardrails.service.js';
import { GiftSuggestionsService } from '../../../src/modules/commerce/gifts/gift-suggestions.service.js';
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

const BOB = 'bbbbbbbb-8484-4848-8484-848484848484';
const CANDLE = 'cccccccc-8484-4848-8484-848484848484';
const MUG = 'dddddddd-8484-4848-8484-848484848484';
const WISHED = 'eeeeeeee-8484-4848-8484-848484848484';

const SUGGEST_ROW = promptRow({
  key: 'gift.suggest',
  featureKey: 'gift.send',
  template:
    'Interests: {{interests}}. Wishlist:\n{{wishlist}}\nProducts:\n{{products}}\nAt most {{max}}.',
});

const GOOD = JSON.stringify({
  suggestions: [{ product: 'P1', why: 'They said they like candles.' }],
});

const principal = { id: ALICE } as never;

describe('GiftSuggestionsService', () => {
  let provider: FakeAiProvider;
  let entitlements: FakeEntitlements;
  let config: FakeConfigStore;
  let flagOn: boolean;
  let interests: string[];
  let wishlistIds: string[];
  let wishlistAsked: { ownerId: string; limit: number }[];

  const cards = new Map<string, unknown>([
    [
      CANDLE,
      {
        productId: CANDLE,
        name: 'Beeswax candle',
        businessId: BOB,
        businessName: 'Hive & Wick',
      },
    ],
    [MUG, { productId: MUG, name: 'Stoneware mug', businessId: BOB, businessName: 'Hive & Wick' }],
    [
      WISHED,
      { productId: WISHED, name: 'A thing on their list', businessId: BOB, businessName: 'Hive' },
    ],
  ]);

  const products = {
    candidates: async (): Promise<unknown[]> => [{ productId: CANDLE }, { productId: MUG }],
    cards: async (ids: readonly string[]): Promise<Map<string, unknown>> =>
      new Map(ids.flatMap((id) => (cards.has(id) ? [[id, cards.get(id)] as const] : []))),
  };

  const wishlists = {
    publicWishlistProducts: async (
      _principal: unknown,
      ownerId: string,
      limit: number,
    ): Promise<readonly string[]> => {
      wishlistAsked.push({ ownerId, limit });
      return wishlistIds;
    },
  };

  const profiles = {
    publicAttributesOf: async (): Promise<ReadonlyMap<string, unknown>> =>
      new Map([[BOB, { interests }]]),
  };

  const build = (answer = GOOD): GiftSuggestionsService => {
    provider = new FakeAiProvider({ answer });
    return new GiftSuggestionsService(
      config as never,
      { isOn: async (): Promise<boolean> => flagOn } as never,
      new AiService(
        new FakePromptStore([SUGGEST_ROW]) as never,
        new FakeProviderRegistry(provider) as never,
        new GuardrailsService(),
        new FakeUsageService() as never,
        config as never,
        entitlements as never,
        openIntegrationGate(),
      ),
      products as never,
      wishlists as never,
      profiles as never,
    );
  };

  const ask = async (service = build()) =>
    service.suggest({ principal, recipientUserId: BOB, region: 'GB' });

  beforeEach(() => {
    flagOn = true;
    interests = ['candles'];
    wishlistIds = [WISHED];
    wishlistAsked = [];
    entitlements = new FakeEntitlements();
    config = new FakeConfigStore({ 'ai.model_pricing': {} });
  });

  /* ------------------------------------------------- the mocked provider */

  it('resolves a pick back to the product it was offered', async () => {
    expect(await ask()).toEqual({
      available: true,
      items: [
        {
          productId: CANDLE,
          productName: 'Beeswax candle',
          businessId: BOB,
          businessName: 'Hive & Wick',
          why: 'They said they like candles.',
        },
      ],
    });
  });

  /* -------------------------------------------------------- the grounding */

  it('asks collections for the recipient’s list rather than reading one', async () => {
    await ask();

    // The rule about who may see a wishlist lives in `modules/content`, and
    // a copy of it here would be a second place for it to go wrong.
    expect(wishlistAsked).toEqual([{ ownerId: BOB, limit: 20 }]);
  });

  it('sends the model the public facts and the candidate names, and no ids', async () => {
    await ask();

    expect(provider.lastPrompt).toContain('candles');
    expect(provider.lastPrompt).toContain('A thing on their list');
    expect(provider.lastPrompt).toContain('Beeswax candle');
    expect(provider.lastPrompt).not.toContain(BOB);
    expect(provider.lastPrompt).not.toContain(CANDLE);
  });

  it('offers nothing when nothing about the recipient is publicly readable', async () => {
    interests = [];
    wishlistIds = [];

    // Not a fallback drawn from what the *sender* likes: that would be a
    // recommendation the sender would read as something the platform knows
    // about the recipient.
    expect(await ask()).toEqual({ available: false, items: [] });
    expect(provider.callCount).toBe(0);
  });

  /* ----------------------------------------------- what is not on the list */

  it('drops a product the model invented, keeping the ones it did not', async () => {
    const service = build(
      JSON.stringify({
        suggestions: [
          { product: 'P9', why: 'Invented.' },
          { product: 'P2', why: 'They drink a lot of tea.' },
        ],
      }),
    );

    const answer = await ask(service);

    expect(answer.items).toEqual([
      {
        productId: MUG,
        productName: 'Stoneware mug',
        businessId: BOB,
        businessName: 'Hive & Wick',
        why: 'They drink a lot of tea.',
      },
    ]);
  });

  it('is unavailable when every pick was invented', async () => {
    const service = build(JSON.stringify({ suggestions: [{ product: 'P9', why: 'Invented.' }] }));

    expect(await ask(service)).toEqual({ available: false, items: [] });
  });

  it('is unavailable when the model writes prose', async () => {
    expect(await ask(build('How about some flowers?'))).toEqual({ available: false, items: [] });
  });

  /* ------------------------------------------------------------- gates */

  it('is off behind its flag, without reaching the provider', async () => {
    flagOn = false;

    expect(await ask()).toEqual({ available: false, items: [] });
    expect(provider.callCount).toBe(0);
  });

  it('leaves the quota question alone: `gift.send` is a boolean the guard spent nothing on', async () => {
    await ask();

    expect(entitlements.asked).toEqual([{ featureKey: 'gift.send', consume: true }]);
  });

  it('is unavailable when `can()` refuses, without reaching the provider', async () => {
    entitlements.deny('plan');

    expect(await ask()).toEqual({ available: false, items: [] });
    expect(provider.callCount).toBe(0);
  });

  /* ---------------------------------------------------- the kill switch */

  it('is disabled by `ai.enabled`, before anything reaches the vendor', async () => {
    config.set('ai.enabled', false);

    expect(await ask()).toEqual({ available: false, items: [] });
    expect(provider.callCount).toBe(0);
    expect(entitlements.asked).toEqual([]);
  });
});
