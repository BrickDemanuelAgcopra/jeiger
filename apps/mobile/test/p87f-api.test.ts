/**
 * The three API modules TASK-087f added, and the one rule the Boost screen
 * keeps to itself (`EVT-10`, `PROF-6`; P87f).
 *
 * The shape of these tests is `dating-api.test.ts`': mock `@/lib/api/client`'s
 * `api`, keep the real error classes, and assert both halves of every call —
 * the request that goes out and the answer that comes back. What is worth
 * proving here is mostly about **which status means what**, because that is the
 * decision each module makes and the one a screen cannot see.
 */

import type { ErrorEnvelope } from '@jeiger/contracts';

const mockApi = jest.fn();
jest.mock('@/lib/api/client', () => {
  const actual = jest.requireActual<typeof import('@/lib/api/client')>('@/lib/api/client');
  return { ...actual, api: (...args: unknown[]) => mockApi(...args) };
});

import { ApiError } from '@/lib/api/client';
import { cancelBoost, isRefused, myBoosts, promotionPackages } from '@/lib/api/ads';
import { mintDatingCode, scanDatingCode } from '@/lib/api/instant-match';
import {
  acceptRecommendation,
  readRecommendation,
  recommendProfile,
  revokeRecommendation,
  sentRecommendations,
} from '@/lib/api/recommendations';
import { BOOST_CODES, BOOST_STATUS_LABELS, boostRefusalSentence } from '@/lib/boost-view';
import { AD_CAMPAIGN_STATUSES } from '@jeiger/contracts';

const EVENT = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const LINK = '33333333-3333-4333-8333-333333333333';
/** 43 base64url characters — the shape `randomBytes(32).toString('base64url')` makes. */
const TOKEN = 'a'.repeat(43);

function failure(status: number, reason?: string, message = 'Refused.'): ApiError {
  const envelope = {
    code: status === 404 ? 'not_found' : status === 503 ? 'service_unavailable' : 'forbidden',
    message,
    fieldErrors: [],
    details: reason === undefined ? {} : { reason },
  } as unknown as ErrorEnvelope;
  return new ApiError(status, envelope);
}

beforeEach(() => mockApi.mockReset());

describe('the Event Boost reads', () => {
  it('asks the two routes the screen needs and unwraps their envelopes', async () => {
    mockApi.mockResolvedValueOnce({ items: [] });
    expect(await promotionPackages()).toEqual([]);
    expect((mockApi.mock.calls[0] as [{ path: string }])[0]).toEqual({ path: '/ads/packages' });

    mockApi.mockResolvedValueOnce({ items: [] });
    expect(await myBoosts()).toEqual([]);
    expect((mockApi.mock.calls[1] as [{ path: string }])[0]).toEqual({
      path: '/me/ads/promotions',
    });
  });

  it('keeps a 404 that carries a reason as a refusal, and flattens a bare one', async () => {
    /*
     * `boost_unavailable` is a 404 on purpose — an operator's switch does not
     * advertise the feature it has switched off — so a screen reading it as
     * "there are no packages" would tell an organizer the catalogue is empty
     * when the feature is simply not running here.
     */
    mockApi.mockRejectedValueOnce(failure(404, 'boost_unavailable', 'Not available.'));
    const off = await promotionPackages();
    expect(isRefused(off)).toBe(true);
    expect(off).toMatchObject({ refused: true, status: 404, reason: 'boost_unavailable' });

    mockApi.mockRejectedValueOnce(failure(404));
    expect(await promotionPackages()).toBeNull();
  });

  it('keeps a pipeline step, and rethrows anything it has no answer for', async () => {
    mockApi.mockRejectedValueOnce(failure(403, 'plan'));
    expect(await myBoosts()).toMatchObject({ refused: true, reason: 'plan' });

    mockApi.mockRejectedValueOnce(failure(503));
    expect(await myBoosts()).toMatchObject({ refused: true, status: 503 });

    mockApi.mockRejectedValueOnce(new Error('socket'));
    await expect(myBoosts()).rejects.toThrow('socket');
  });

  it('throws on a cancel rather than answering a section, because it is a write', async () => {
    mockApi.mockResolvedValueOnce({});
    await cancelBoost(LINK).catch(() => undefined);
    expect((mockApi.mock.calls[0] as [{ method: string; path: string }])[0]).toEqual({
      method: 'POST',
      path: `/me/ads/promotions/${LINK}/cancel`,
    });

    mockApi.mockRejectedValueOnce(failure(409, 'invalid_transition'));
    await expect(cancelBoost(LINK)).rejects.toBeInstanceOf(ApiError);
  });
});

describe('what a Boost screen says', () => {
  it('labels every status a campaign can be in', () => {
    // A status somebody adds later must not reach a buyer's screen as a key.
    for (const status of AD_CAMPAIGN_STATUSES) {
      expect(BOOST_STATUS_LABELS[status]).toEqual(expect.any(String));
      expect(BOOST_STATUS_LABELS[status].length).toBeGreaterThan(0);
    }
    expect(Object.keys(BOOST_STATUS_LABELS).toSorted()).toEqual(
      [...AD_CAMPAIGN_STATUSES].toSorted(),
    );
  });

  it('words the 503 itself and leaves every other sentence to the API', () => {
    /*
     * A 5xx is stripped of its message and its details on purpose (q680), so
     * the person who has just tried to buy something is told "an unexpected
     * error occurred". What is true of every 503 on this path is that nothing
     * was charged, and that is what the screen says.
     */
    expect(boostRefusalSentence('service_unavailable', 'An unexpected error occurred.')).toContain(
      'nothing was charged',
    );
    // The cap carries the number, which is a config row no client can read.
    expect(
      boostRefusalSentence('too_many_boosts', 'You can have 3 boosts running or waiting at once.'),
    ).toBe('You can have 3 boosts running or waiting at once.');
  });

  it('has something to say for every code this screen can be shown', () => {
    for (const code of BOOST_CODES) {
      expect(boostRefusalSentence(code, 'The API’s sentence.').length).toBeGreaterThan(0);
    }
    // And for one it has never heard of, rather than an empty box.
    expect(boostRefusalSentence('something_new', '')).toBe('That could not be done.');
  });
});

describe('Instant Match', () => {
  it('mints with a POST, because asking again replaces what you were showing', async () => {
    mockApi.mockResolvedValueOnce({});
    await mintDatingCode(EVENT).catch(() => undefined);
    expect((mockApi.mock.calls[0] as [{ method: string; path: string }])[0]).toEqual({
      method: 'POST',
      path: `/events/${EVENT}/dating-code`,
    });
  });

  it('sends the bare code and nothing else', async () => {
    mockApi.mockResolvedValueOnce({});
    await scanDatingCode(EVENT, TOKEN).catch(() => undefined);
    expect((mockApi.mock.calls[0] as [{ body: unknown; path: string }])[0]).toEqual({
      method: 'POST',
      path: `/events/${EVENT}/instant-matches`,
      body: { code: TOKEN },
    });
  });

  it('refuses to send a body the strict schema would not accept', async () => {
    // A URL scanned out of somebody's QR is not a code; the schema bounds it.
    await expect(scanDatingCode(EVENT, 'x'.repeat(201))).rejects.toThrow();
    expect(mockApi).not.toHaveBeenCalled();
  });
});

describe('recommendation links', () => {
  it('mints against the subject and reads the link without spending it', async () => {
    mockApi.mockResolvedValueOnce({});
    await recommendProfile(USER).catch(() => undefined);
    expect((mockApi.mock.calls[0] as [{ method: string; path: string }])[0]).toEqual({
      method: 'POST',
      path: `/profiles/${USER}/recommendations`,
    });

    mockApi.mockResolvedValueOnce({});
    await readRecommendation(TOKEN).catch(() => undefined);
    const read = (mockApi.mock.calls[1] as [{ path: string; method?: string }])[0];
    expect(read.path).toBe(`/recommendations?t=${TOKEN}`);
    expect(read.method).toBeUndefined();
  });

  it('accepts with the token in the body, never in the query string', async () => {
    /*
     * The spendable half stays out of anything that logs a URL — which is the
     * same reason the API put it in the body rather than beside the read's `t`.
     */
    mockApi.mockResolvedValueOnce({});
    await acceptRecommendation(TOKEN).catch(() => undefined);
    const call = (mockApi.mock.calls[0] as [{ path: string; body: unknown }])[0];
    expect(call).toEqual({ method: 'POST', path: '/recommendations/accept', body: { t: TOKEN } });
    expect(call.path).not.toContain(TOKEN);
  });

  it('checks the token’s shape before spending a request on it', async () => {
    /* oxlint-disable no-await-in-loop -- each shape is asserted in turn */
    for (const bad of ['', 'short', `${TOKEN}extra`, 'a'.repeat(42)]) {
      await expect(readRecommendation(bad)).rejects.toThrow(TypeError);
      await expect(acceptRecommendation(bad)).rejects.toThrow(TypeError);
    }
    /* oxlint-enable no-await-in-loop */
    expect(mockApi).not.toHaveBeenCalled();
  });

  it('parses the sent list as the bare array it is, not as an envelope', async () => {
    /*
     * `GET /me/recommendations` answers an array while `GET /ads/packages` and
     * `GET /me/ads/promotions` both answer `{ items }`. A client that assumed
     * one envelope would read this one as a failure.
     */
    mockApi.mockResolvedValueOnce([]);
    expect(await sentRecommendations()).toEqual([]);
    const [, schema] = mockApi.mock.calls[0] as [unknown, { safeParse: (v: unknown) => unknown }];
    expect((schema.safeParse([]) as { success: boolean }).success).toBe(true);
    expect((schema.safeParse({ items: [] }) as { success: boolean }).success).toBe(false);
  });

  it('revokes by id with a DELETE', async () => {
    mockApi.mockResolvedValueOnce({});
    await revokeRecommendation(LINK).catch(() => undefined);
    expect((mockApi.mock.calls[0] as [{ method: string; path: string }])[0]).toEqual({
      method: 'DELETE',
      path: `/me/recommendations/${LINK}`,
    });
  });
});
