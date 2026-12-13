/**
 * The phone's gift API layer (P76 · TASK-076b): what goes on the wire, what
 * comes back parsed, and the web checkout the "Gift this" button opens.
 */

const mockApi = jest.fn();
jest.mock('@/lib/api/client', () => {
  const actual = jest.requireActual<typeof import('@/lib/api/client')>('@/lib/api/client');
  return { ...actual, api: (...args: unknown[]) => mockApi(...args) };
});

import { GiftCodeRevealSchema, ReceivedGiftSchema } from '@jeiger/contracts';

import { giftCheckoutUrl, receivedGift, revealGiftCode } from '@/lib/api/gifts';

const GIFT = '9a111111-0000-4000-8000-000000000076';
const PRODUCT = '9a111111-0000-4000-8000-000000000077';

beforeEach(() => mockApi.mockReset());

describe('gifts', () => {
  it('reads a received gift through its own route, parsed with the wire schema', async () => {
    mockApi.mockResolvedValueOnce({ id: GIFT });
    await receivedGift(GIFT);
    expect(mockApi).toHaveBeenCalledWith(
      { path: `/me/gifts/received/${GIFT}` },
      ReceivedGiftSchema,
    );
  });

  it('issues a code with a POST to the gift’s own route', async () => {
    mockApi.mockResolvedValueOnce({ giftId: GIFT, code: 'K7Q2-9MZX-4TRB', expiresAt: 'x' });
    const revealed = await revealGiftCode(GIFT);
    expect(revealed.code).toBe('K7Q2-9MZX-4TRB');
    expect(mockApi).toHaveBeenCalledWith(
      { method: 'POST', path: `/me/gifts/${GIFT}/code` },
      GiftCodeRevealSchema,
    );
  });

  it('opens the web checkout for the product, on the site origin', () => {
    const url = new URL(giftCheckoutUrl(PRODUCT));
    expect(url.pathname).toBe('/gifts/new');
    expect(url.searchParams.get('productId')).toBe(PRODUCT);
  });

  it('carries the combination chosen on the product screen (TASK-294)', () => {
    const variant = '9a111111-0000-4000-8000-000000000294';
    const url = new URL(giftCheckoutUrl(PRODUCT, null, variant));
    expect(url.searchParams.get('productId')).toBe(PRODUCT);
    expect(url.searchParams.get('variantId')).toBe(variant);
    expect(new URL(giftCheckoutUrl(PRODUCT)).searchParams.has('variantId')).toBe(false);
  });
});
