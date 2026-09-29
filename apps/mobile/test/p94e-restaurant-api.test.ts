/**
 * Reserve and Join Waitlist on the phone — the API layer and the paths
 * (TASK-094e, `RST-1`).
 *
 * What is proved here rather than on a device: that the texted status link
 * goes out with **no session** (a universal link is a capability the OS
 * delivers, and the e2e that would follow one cannot run — the P56 rule), that
 * every refusal on that link reads the same, and that every path the seeded
 * copy, a texted link and a published booking link carry has a screen file —
 * Expo Router's typed routes are not checked in CI (q687), so a moved file
 * would break every push silently.
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  RESERVATION_STATUSES,
  RESTAURANT_DEEP_LINK_TEMPLATES,
  ReservationAvailabilitySchema,
  ReservationOptionsSchema,
  WAITLIST_STATUSES,
  bookingLinkPath,
  reservationPath,
  waitlistPartyPath,
  waitlistStatusPath,
} from '@jeiger/contracts';

const mockApi = jest.fn();
jest.mock('@/lib/api/client', () => {
  const actual = jest.requireActual<typeof import('@/lib/api/client')>('@/lib/api/client');
  return { ...actual, api: (...args: unknown[]) => mockApi(...args) };
});

import { ApiError } from '@/lib/api/client';
import { pathFromDeepLink } from '@/lib/deep-links';
import {
  availability,
  holdTable,
  leaveByToken,
  orderFrom,
  orderingOptions,
  publicMenus,
  reservationOptions,
  waitlistByToken,
} from '@/lib/api/restaurant';
import {
  RESERVATION_STATUS_LABEL,
  WAITLIST_GONE,
  WAITLIST_STATUS_LABEL,
  dayLabel,
  minutesUntil,
  policySentence,
} from '@/lib/reservation-copy';
import {
  joinWaitlistPath,
  menuPath,
  readHoldParam,
  readLinkCodeParam,
  reservePath,
} from '@/lib/restaurant-routes';

const SITE = 'https://jeiger.app';
const ID = (n: number): string => `9a222222-0000-4000-8000-${String(n).padStart(12, '0')}`;
const APP = join(__dirname, '..', 'app');

const PARTY = {
  id: ID(1),
  businessId: ID(2),
  businessName: 'The Old Hall',
  status: 'waiting',
  source: 'host',
  partySize: 2,
  guestName: 'Sam',
  position: 1,
  partiesAhead: 0,
  quotedWaitMinutes: 10,
  quotedSource: 'heuristic',
  estimatedWaitMinutes: 10,
  joinedAt: '2026-09-27T18:00:00.000Z',
  notifiedAt: null,
  claimDeadline: null,
  closedAt: null,
};

function answer(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

beforeEach(() => {
  mockApi.mockReset();
});

describe('the reads and the hold', () => {
  it('asks the options and the day’s availability parsed with the wire schemas', async () => {
    mockApi.mockResolvedValueOnce({});
    await reservationOptions(ID(2));
    expect(mockApi).toHaveBeenCalledWith(
      { path: `/restaurants/${ID(2)}/reservations/options` },
      ReservationOptionsSchema,
    );

    mockApi.mockResolvedValueOnce({});
    await availability(ID(2), '2026-10-03', 4);
    expect(mockApi).toHaveBeenLastCalledWith(
      { path: `/restaurants/${ID(2)}/reservations/availability?date=2026-10-03&partySize=4` },
      ReservationAvailabilitySchema,
    );
  });

  it('turns a switched-off restaurant into a Refused keeping the step, and a 404 into null', async () => {
    mockApi.mockRejectedValueOnce(
      new ApiError(403, {
        code: 'forbidden',
        message: 'Not available here.',
        fieldErrors: [],
        details: { reason: 'flag' },
      }),
    );
    await expect(reservationOptions(ID(2))).resolves.toEqual({
      refused: true,
      status: 403,
      reason: 'flag',
      message: 'Not available here.',
    });

    mockApi.mockRejectedValueOnce(
      new ApiError(404, { code: 'not_found', message: 'No.', fieldErrors: [] }),
    );
    await expect(reservationOptions(ID(2))).resolves.toBeNull();
  });

  it('holds with a POST carrying exactly the request', async () => {
    mockApi.mockResolvedValueOnce({ id: ID(9) });
    const request = {
      startsAt: '2026-10-03T19:00:00.000Z',
      partySize: 2,
      areaId: null,
      guaranteeArea: false,
      linkCode: 'ABCDEFGH12',
    };
    await holdTable(ID(2), request);
    expect(mockApi.mock.calls[0]?.[0]).toEqual({
      method: 'POST',
      path: `/restaurants/${ID(2)}/reservations`,
      body: request,
    });
  });
});

describe('the texted status link', () => {
  const fetchMock = jest.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
  });

  it('answers not_found for no token without asking anybody', async () => {
    await expect(waitlistByToken(undefined)).resolves.toEqual({ kind: 'not_found' });
    await expect(waitlistByToken('')).resolves.toEqual({ kind: 'not_found' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('reads and leaves with no Authorization header — the link is the identity', async () => {
    fetchMock.mockResolvedValueOnce(answer(200, PARTY));
    await expect(waitlistByToken('tok en')).resolves.toEqual({ kind: 'ok', party: PARTY });
    fetchMock.mockResolvedValueOnce(answer(200, { ...PARTY, status: 'cancelled' }));
    await expect(leaveByToken('tok en')).resolves.toMatchObject({ kind: 'ok' });

    const [readUrl, readInit] = fetchMock.mock.calls[0] as [string, RequestInit];
    const [leaveUrl, leaveInit] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(readUrl).toMatch(/\/waitlist\/status\?t=tok\+en$/u);
    expect(leaveUrl).toMatch(/\/waitlist\/status\/cancel$/u);
    // The token travels in the body to leave, never in the path.
    expect(JSON.parse(String(leaveInit.body))).toEqual({ t: 'tok en' });
    for (const init of [readInit, leaveInit]) {
      const headers = (init.headers ?? {}) as Record<string, string>;
      expect(Object.keys(headers).map((key) => key.toLowerCase())).not.toContain('authorization');
    }
  });

  it('reads every refusal the same — expired, replaced and never real are one answer', async () => {
    for (const status of [400, 404, 409, 410, 429]) {
      fetchMock.mockResolvedValueOnce(answer(status, { code: 'x', message: 'no' }));
      // oxlint-disable-next-line no-await-in-loop -- one answer at a time, in order.
      await expect(waitlistByToken('t')).resolves.toEqual({ kind: 'not_found' });
      fetchMock.mockResolvedValueOnce(answer(status, { code: 'x', message: 'no' }));
      // oxlint-disable-next-line no-await-in-loop -- see above.
      await expect(leaveByToken('t')).resolves.toEqual({ kind: 'not_found' });
    }
  });

  it('lets a server failure through rather than calling it a dead link', async () => {
    fetchMock.mockResolvedValueOnce(answer(500, { code: 'internal_error', message: 'x' }));
    await expect(waitlistByToken('t')).rejects.toBeInstanceOf(ApiError);
  });
});

describe('the menu and the Order tap (P98c, q887)', () => {
  const fetchMock = jest.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
  });

  it('posts the tap with no Authorization header — a surface, never a person', async () => {
    fetchMock.mockResolvedValueOnce(
      answer(201, { referralId: ID(9), url: 'https://order.example/old-hall' }),
    );
    await expect(orderFrom(ID(2), ID(3))).resolves.toEqual({
      referralId: ID(9),
      url: 'https://order.example/old-hall',
    });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(new RegExp(`/restaurants/${ID(2)}/ordering/referrals$`, 'u'));
    expect(JSON.parse(String(init.body))).toEqual({ linkId: ID(3), surface: 'business_page' });
    const headers = (init.headers ?? {}) as Record<string, string>;
    expect(Object.keys(headers).map((key) => key.toLowerCase())).not.toContain('authorization');
  });

  it('refuses an answer that is not an https URL rather than opening it', async () => {
    fetchMock.mockResolvedValueOnce(answer(201, { referralId: ID(9), url: 'http://x.example/' }));
    await expect(orderFrom(ID(2), ID(3))).rejects.toBeInstanceOf(ApiError);
  });

  it('reads the menus and the options, and any failure as nothing to show', async () => {
    mockApi.mockResolvedValueOnce({ menus: [] }).mockResolvedValueOnce({ options: [] });
    await expect(publicMenus(ID(2))).resolves.toEqual([]);
    await expect(orderingOptions(ID(2))).resolves.toEqual([]);
    expect(mockApi.mock.calls.map(([request]) => (request as { path: string }).path)).toEqual([
      `/restaurants/${ID(2)}/menus`,
      `/restaurants/${ID(2)}/ordering`,
    ]);

    mockApi.mockRejectedValue(new ApiError(503, { code: 'x', message: 'off' } as never));
    await expect(publicMenus(ID(2))).resolves.toEqual([]);
    await expect(orderingOptions(ID(2))).resolves.toEqual([]);
  });

  it('the Menu screen has a file', () => {
    expect(
      existsSync(join(APP, `${String(menuPath('old-hall')).replace('/old-hall', '/[slug]')}.tsx`)),
    ).toBe(true);
  });
});

describe('every path a message or a link carries lands on a screen file', () => {
  it('the seeded push copy’s two templates', () => {
    expect(RESTAURANT_DEEP_LINK_TEMPLATES).toEqual({
      reservation: '/reservations/{{reservationId}}',
      waitlistParty: '/waitlist/{{partyId}}',
    });
    expect(pathFromDeepLink(`jeiger:/${reservationPath(ID(1))}`, SITE)).toBe(
      reservationPath(ID(1)),
    );
    expect(existsSync(join(APP, 'reservations', '[reservationId].tsx'))).toBe(true);
    expect(pathFromDeepLink(`jeiger:/${waitlistPartyPath(ID(1))}`, SITE)).toBe(
      waitlistPartyPath(ID(1)),
    );
    expect(existsSync(join(APP, 'waitlist', '[partyId].tsx'))).toBe(true);
  });

  it('the texted status link, which must not fall into the party route', () => {
    // Before P94e the phone claimed this path and routed it to `[partyId]`
    // with `status` as the id. A literal route file beats the dynamic one.
    expect(pathFromDeepLink(`${SITE}${waitlistStatusPath('abc')}`, SITE)).toBe(
      '/waitlist/status?t=abc',
    );
    expect(existsSync(join(APP, 'waitlist', 'status.tsx'))).toBe(true);
  });

  it('a published booking link, the listing’s two screens and my bookings', () => {
    expect(pathFromDeepLink(`${SITE}${bookingLinkPath('ABCDEFGH12')}`, SITE)).toBe(
      '/book/ABCDEFGH12',
    );
    expect(existsSync(join(APP, 'book', '[code].tsx'))).toBe(true);
    expect(reservePath('old-hall')).toBe('/biz/old-hall/reserve');
    expect(reservePath('old-hall', 'ABCDEFGH12')).toBe('/biz/old-hall/reserve?link=ABCDEFGH12');
    expect(existsSync(join(APP, 'biz', '[slug]', 'reserve.tsx'))).toBe(true);
    expect(joinWaitlistPath('old-hall')).toBe('/biz/old-hall/waitlist');
    expect(existsSync(join(APP, 'biz', '[slug]', 'waitlist.tsx'))).toBe(true);
    expect(existsSync(join(APP, 'reservations', 'index.tsx'))).toBe(true);
  });
});

describe('what the screens read and say', () => {
  it('keeps only a hold that is an id and a link code of the published shape', () => {
    expect(readHoldParam(ID(3))).toBe(ID(3));
    expect(readHoldParam([ID(3), ID(4)])).toBe(ID(3));
    expect(readHoldParam('not-an-id')).toBeUndefined();
    expect(readHoldParam(undefined)).toBeUndefined();
    expect(readLinkCodeParam('ABCDEFGH12')).toBe('ABCDEFGH12');
    expect(readLinkCodeParam('short')).toBeUndefined();
    expect(readLinkCodeParam('ABCDEFGH1!')).toBeUndefined();
  });

  it('words every status, never printing an enum (q459)', () => {
    for (const status of RESERVATION_STATUSES) {
      expect(RESERVATION_STATUS_LABEL[status]).toMatch(/^[A-Z]/u);
      expect(RESERVATION_STATUS_LABEL[status]).not.toContain('_');
    }
    for (const status of WAITLIST_STATUSES) {
      expect(WAITLIST_STATUS_LABEL[status]).toMatch(/^[A-Z]/u);
      expect(WAITLIST_GONE[status]).toMatch(/\.$/u);
    }
  });

  it('describes the policy as recorded, never charged', () => {
    const base = {
      freeCancelMinutes: 0,
      lateCancelFeeMinorPerPerson: 0,
      noShowFeeMinorPerPerson: 0,
      currency: null,
      cardRequired: 'never',
      cardRequiredFromParty: null,
    } as const;
    expect(policySentence(base)).toBe('Free to cancel at any time.');
    expect(policySentence({ ...base, freeCancelMinutes: 120 })).toBe(
      'Free to cancel up to 120 minutes before.',
    );
    expect(policySentence({ ...base, freeCancelMinutes: 60, cardRequired: 'always' })).toMatch(
      /asks for a card on some bookings/u,
    );
  });

  it('counts minutes down to zero and no further, and keeps a venue date on its day', () => {
    const now = new Date('2026-09-27T18:00:00.000Z');
    expect(minutesUntil('2026-09-27T18:04:01.000Z', now)).toBe(5);
    expect(minutesUntil('2026-09-27T17:00:00.000Z', now)).toBe(0);
    // Noon UTC formatted in UTC: no device zone can move it to the day before.
    expect(dayLabel('2026-10-03')).toMatch(/3/u);
  });
});
