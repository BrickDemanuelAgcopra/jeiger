/**
 * The phone's settlement API layer (P77 · TASK-077b · `CS-8`): what goes on
 * the wire, what comes back parsed, and the web page the "Pay" button opens.
 */

const mockApi = jest.fn();
jest.mock('@/lib/api/client', () => {
  const actual = jest.requireActual<typeof import('@/lib/api/client')>('@/lib/api/client');
  return { ...actual, api: (...args: unknown[]) => mockApi(...args) };
});

import { MySettlementChargeSchema, MySettlementsSchema } from '@jeiger/contracts';

import { mySettlementCharge, mySettlements, sharePaymentUrl } from '@/lib/api/settlements';
import { pathFromDeepLink } from '@/lib/deep-links';

const CHARGE = '9a111111-0000-4000-8000-000000000077';

beforeEach(() => mockApi.mockReset());

describe('settlements', () => {
  it('reads the account’s shares and one share, parsed with the wire schemas', async () => {
    mockApi.mockResolvedValue({});
    await mySettlements();
    await mySettlementCharge(CHARGE);
    expect(mockApi).toHaveBeenNthCalledWith(1, { path: '/me/settlements' }, MySettlementsSchema);
    expect(mockApi).toHaveBeenNthCalledWith(
      2,
      { path: `/me/settlements/charges/${CHARGE}` },
      MySettlementChargeSchema,
    );
  });

  it('opens the share from the push and inbox deep link, on both schemes', () => {
    expect(pathFromDeepLink(`jeiger://settlements/${CHARGE}`)).toBe(`/settlements/${CHARGE}`);
    expect(pathFromDeepLink(`https://jeiger.app/settlements/${CHARGE}`, 'https://jeiger.app')).toBe(
      `/settlements/${CHARGE}`,
    );
  });

  it('pays on the web page for the share, on the site origin, with no token', () => {
    const url = new URL(sharePaymentUrl(CHARGE));
    expect(url.pathname).toBe(`/settlements/${CHARGE}`);
    expect(url.search).toBe('');
  });
});
