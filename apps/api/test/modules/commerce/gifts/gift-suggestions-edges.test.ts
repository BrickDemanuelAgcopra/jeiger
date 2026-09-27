/**
 * P84a · the edges of `GiftSuggestionsService` that `gift-suggestions.test.ts`
 * does not walk: each optional port absent or failing, a request with no
 * region, and a model that never answers inside its bound. Every one of them
 * must end as `available: false` or as less grounding — never as a throw,
 * because a suggestion is a nicety on a checkout sheet.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { GIFT_SUGGESTIONS_UNAVAILABLE } from '@jeiger/contracts';

import { GiftSuggestionsService } from '../../../../src/modules/commerce/gifts/gift-suggestions.service.js';
import { FakeConfigStore } from '../support/commerce-fakes.js';
import { BUSINESS, FRIEND, PRODUCT, SENDER } from './gift-fakes.js';

const principal = { id: SENDER } as never;
const request = { principal, recipientUserId: FRIEND, region: null };
const GOOD = JSON.stringify({ suggestions: [{ product: 'P1', why: 'They like cake.' }] });

const card = {
  productId: PRODUCT,
  name: 'Chocolate cake',
  businessId: BUSINESS,
  businessName: 'The Bakery',
};

function harness(
  overrides: {
    ai?: unknown;
    products?: unknown;
    wishlists?: unknown;
    profiles?: unknown;
    config?: FakeConfigStore;
  } = {},
) {
  const flags = {
    asked: [] as unknown[],
    isOn: async (_key: string, ctx: unknown) => {
      flags.asked.push(ctx);
      return true;
    },
  };
  const runs: { variables: Record<string, string>; context: Record<string, unknown> }[] = [];
  const ai = {
    isEnabled: async () => true,
    run: async (
      _key: string,
      variables: Record<string, string>,
      context: Record<string, unknown>,
    ) => {
      runs.push({ variables, context });
      return { text: GOOD };
    },
  };
  const products = {
    candidates: async () => [{ productId: PRODUCT }, { productId: 'gone' }],
    cards: async (ids: readonly string[]) =>
      new Map(ids.filter((id) => id === PRODUCT).map((id) => [id, card])),
  };
  const wishlists = { publicWishlistProducts: async () => [PRODUCT, 'gone'] };
  const profiles = {
    publicAttributesOf: async () => new Map([[FRIEND, { interests: ['baking'] }]]),
  };
  const service = new GiftSuggestionsService(
    (overrides.config ?? new FakeConfigStore()) as never,
    flags as never,
    ('ai' in overrides ? overrides.ai : ai) as never,
    ('products' in overrides ? overrides.products : products) as never,
    ('wishlists' in overrides ? overrides.wishlists : wishlists) as never,
    ('profiles' in overrides ? overrides.profiles : profiles) as never,
  );
  return { service, flags, runs };
}

const failing = async () => {
  throw 'unreachable';
};

afterEach(() => {
  vi.useRealTimers();
});

describe('GiftSuggestionsService edges', () => {
  it('suggests with no region, naming only the wishlist products it could read', async () => {
    const { service, flags, runs } = harness();

    const answer = await service.suggest(request);

    expect(answer.available).toBe(true);
    expect(flags.asked).toEqual([{ userId: SENDER }]);
    expect(runs[0]?.context).toEqual({ userId: SENDER, audience: 'consumer' });
    expect(runs[0]?.variables.wishlist).toBe('Chocolate cake');
    expect(runs[0]?.variables.products).toBe('P1: Chocolate cake');
  });

  it('is unavailable without an AI engine', async () => {
    expect(await harness({ ai: null }).service.suggest(request)).toEqual(
      GIFT_SUGGESTIONS_UNAVAILABLE,
    );
  });

  it('grounds on the wishlist alone when the profile port is absent, fails, or knows nothing', async () => {
    for (const profiles of [
      null,
      { publicAttributesOf: failing },
      { publicAttributesOf: async () => new Map() },
    ]) {
      const { service, runs } = harness({ profiles });
      // oxlint-disable-next-line no-await-in-loop -- one harness per case.
      expect((await service.suggest(request)).available).toBe(true);
      expect(runs[0]?.variables.interests).toBe('');
    }
  });

  it('grounds on the interests alone when the wishlist cannot be read', async () => {
    for (const wishlists of [null, { publicWishlistProducts: failing }]) {
      const { service, runs } = harness({ wishlists });
      // oxlint-disable-next-line no-await-in-loop -- one harness per case.
      expect((await service.suggest(request)).available).toBe(true);
      expect(runs[0]?.variables).toMatchObject({ interests: 'baking', wishlist: '' });
    }
  });

  it('is unavailable when the product feed is absent, empty or failing', async () => {
    const noFeed = harness({ products: null });
    expect(await noFeed.service.suggest(request)).toEqual(GIFT_SUGGESTIONS_UNAVAILABLE);

    const failingFeed = harness({ products: { candidates: failing, cards: failing } });
    expect(await failingFeed.service.suggest(request)).toEqual(GIFT_SUGGESTIONS_UNAVAILABLE);

    const noSize = harness({ config: new FakeConfigStore({ 'gift.suggest_candidates': 0 }) });
    expect(await noSize.service.suggest(request)).toEqual(GIFT_SUGGESTIONS_UNAVAILABLE);
    expect(noSize.runs).toHaveLength(0);
  });

  it('is unavailable when the model fails, and when it outlives its bound', async () => {
    const refused = harness({
      ai: { isEnabled: async () => true, run: async () => Promise.reject(new Error('refused')) },
    });
    expect(await refused.service.suggest(request)).toEqual(GIFT_SUGGESTIONS_UNAVAILABLE);

    vi.useFakeTimers();
    const slow = harness({
      ai: { isEnabled: async () => true, run: () => new Promise(() => undefined) },
      config: new FakeConfigStore({ 'gift.suggest_timeout_ms': 50 }),
    });
    const pending = slow.service.suggest(request);
    await vi.advanceTimersByTimeAsync(60);
    expect(await pending).toEqual(GIFT_SUGGESTIONS_UNAVAILABLE);
  });
});
