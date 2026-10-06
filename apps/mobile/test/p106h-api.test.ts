/**
 * The Certified Partner badge, the fair-price estimate and the data licensing
 * consent answer on the phone — the API layer and the words (TASK-106h ·
 * `MON-3`; PRD §12 q1101, q1117).
 *
 * The reads are the web's (`lib/server/business.ts`, `lib/server/data-licensing.ts`):
 * every failure of an estimate or a consent read is a missing section, never a
 * thrown error, and every answer is parsed with the contracts wire schema. The
 * phone has no message catalogue (q853), so its sentences are held here to the
 * web's English, word for word.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  DATA_LICENSING_CONSENT_STATES,
  DataLicensingConsentSchema,
  FairPriceEstimatesSchema,
} from '@jeiger/contracts';

const mockApi = jest.fn();
jest.mock('@/lib/api/client', () => {
  const actual = jest.requireActual<typeof import('@/lib/api/client')>('@/lib/api/client');
  return { ...actual, api: (...args: unknown[]) => mockApi(...args) };
});

import { ApiError } from '@/lib/api/client';
import { fairPriceEstimates, listingFairPrices } from '@/lib/api/certified';
import {
  CONSENT_UNSAVED,
  myDataLicensingConsent,
  setDataLicensingConsent,
} from '@/lib/api/data-licensing';
import {
  CERTIFIED_GENERIC,
  FAIR_PRICE_COPY,
  certifiedWordsOf,
  fairPriceRangeText,
} from '@/lib/certified-copy';
import { DATA_LICENSING_COPY, DATA_LICENSING_STATE_WORDS } from '@/lib/settings-copy';

const ID = (n: number): string => `9a106106-0000-4000-8000-${String(n).padStart(12, '0')}`;
const PLUMBER = { programId: ID(1), badgeLabel: 'Certified Plumber' };
const HEATING = { programId: ID(2), badgeLabel: 'Gas Safe' };

const WEB = JSON.parse(
  readFileSync(join(__dirname, '..', '..', 'web', 'messages', 'en.json'), 'utf8'),
) as {
  business: { badge: { certified: string }; fairPrice: Record<string, string> };
  settings: { dataLicensing: Record<string, string> & { states: Record<string, string> } };
};

function estimates(programId: string, ranges: number) {
  return {
    programId,
    categoryId: ID(9),
    name: 'Plumbing',
    badgeLabel: 'Certified Plumber',
    region: 'US',
    estimates: Array.from({ length: ranges }, (_, index) => ({
      key: `job${String(index)}`,
      label: 'Unclog a drain',
      currency: 'USD',
      lowMinor: 12_000,
      highMinor: 25_000,
    })),
  };
}

const notFound = () => new ApiError(404, { code: 'not_found', message: 'No.', fieldErrors: [] });

beforeEach(() => {
  mockApi.mockReset();
});

describe('the fair-price read', () => {
  it('asks the public route for one region, parsed with the wire schema', async () => {
    mockApi.mockResolvedValue(estimates(PLUMBER.programId, 1));
    await expect(fairPriceEstimates(PLUMBER.programId, 'US')).resolves.toMatchObject({
      programId: PLUMBER.programId,
    });
    expect(mockApi).toHaveBeenCalledWith(
      { path: `/certified-programs/${PLUMBER.programId}/estimates?region=US` },
      FairPriceEstimatesSchema,
    );
  });

  it('is a missing section — never a throw — for a closed program and any failure', async () => {
    mockApi.mockRejectedValueOnce(notFound());
    await expect(fairPriceEstimates(PLUMBER.programId, 'US')).resolves.toBeNull();
    mockApi.mockRejectedValueOnce(new Error('offline'));
    await expect(fairPriceEstimates(PLUMBER.programId, 'US')).resolves.toBeNull();
  });

  it('reads nothing for a listing without a region or without programs', async () => {
    await expect(
      listingFairPrices({ certifiedPrograms: [PLUMBER], region: null }),
    ).resolves.toEqual([]);
    await expect(listingFairPrices({ certifiedPrograms: [], region: 'US' })).resolves.toEqual([]);
    expect(mockApi).not.toHaveBeenCalled();
  });

  it('reads each program for the region, and keeps only those with a range, in order', async () => {
    const third = { programId: ID(3), badgeLabel: 'Boilers' };
    mockApi.mockImplementation(async ({ path }: { path: string }) => {
      if (path.includes(PLUMBER.programId)) return estimates(PLUMBER.programId, 2);
      if (path.includes(HEATING.programId)) throw notFound();
      return estimates(third.programId, 0);
    });
    const shown = await listingFairPrices({
      certifiedPrograms: [PLUMBER, HEATING, third],
      region: 'US',
    });
    expect(shown.map((block) => block.programId)).toEqual([PLUMBER.programId]);
    expect(mockApi).toHaveBeenCalledTimes(3);
    for (const [request] of mockApi.mock.calls as [{ path: string }][]) {
      expect(request.path).toMatch(/\?region=US$/u);
    }
  });
});

describe('the consent answer', () => {
  const ANSWER = {
    granted: true,
    decidedAt: '2026-10-06T10:00:00.000Z',
    basis: 'opt_in',
    included: true,
  };

  it('reads the answer parsed with the wire schema, and is null for any failure', async () => {
    mockApi.mockResolvedValueOnce(ANSWER);
    await expect(myDataLicensingConsent()).resolves.toEqual(ANSWER);
    expect(mockApi).toHaveBeenLastCalledWith(
      { path: '/me/data-licensing/consent' },
      DataLicensingConsentSchema,
    );
    mockApi.mockRejectedValueOnce(new ApiError(503, { code: 'x', message: 'off' } as never));
    await expect(myDataLicensingConsent()).resolves.toBeNull();
  });

  it.each([true, false])('stores the switch state as the answer (%s)', async (granted) => {
    mockApi.mockResolvedValueOnce({ ...ANSWER, granted, included: granted });
    await expect(setDataLicensingConsent(granted)).resolves.toMatchObject({
      ok: true,
      consent: { granted },
    });
    expect(mockApi).toHaveBeenLastCalledWith(
      { method: 'PUT', path: '/me/data-licensing/consent', body: { granted } },
      DataLicensingConsentSchema,
    );
  });

  it('keeps the API sentence below 500 and says nothing changed otherwise', async () => {
    mockApi.mockRejectedValueOnce(
      new ApiError(401, { code: 'unauthenticated', message: 'Sign in again.', fieldErrors: [] }),
    );
    await expect(setDataLicensingConsent(true)).resolves.toEqual({
      ok: false,
      message: 'Sign in again.',
    });
    mockApi.mockRejectedValueOnce(new ApiError(503, { code: 'x', message: 'off' } as never));
    await expect(setDataLicensingConsent(true)).resolves.toEqual({
      ok: false,
      message: CONSENT_UNSAVED,
    });
    // An answer that does not parse is the same: nothing the screen can trust was stored.
    mockApi.mockRejectedValueOnce(new TypeError('unreadable'));
    await expect(setDataLicensingConsent(false)).resolves.toEqual({
      ok: false,
      message: CONSENT_UNSAVED,
    });
  });
});

describe('the words', () => {
  it('reads `certified` as each program label, the generic word without programs, and nothing else', () => {
    expect(certifiedWordsOf(['claimed', 'certified', 'verified'], [PLUMBER, HEATING])).toEqual([
      'Certified Plumber',
      'Gas Safe',
    ]);
    expect(certifiedWordsOf(['certified'], [])).toEqual([CERTIFIED_GENERIC]);
    expect(certifiedWordsOf(['claimed', 'hot_and_new'], [PLUMBER])).toEqual([]);
  });

  it('writes a range in its currency, and one figure where the ends agree', () => {
    expect(
      fairPriceRangeText({ currency: 'USD', lowMinor: 12_000, highMinor: 25_000 }, 'en-US'),
    ).toBe('$120.00 – $250.00');
    expect(
      fairPriceRangeText({ currency: 'USD', lowMinor: 8_000, highMinor: 8_000 }, 'en-US'),
    ).toBe('$80.00');
  });

  it('is the web English, word for word', () => {
    expect(CERTIFIED_GENERIC).toBe(WEB.business.badge.certified);
    expect(FAIR_PRICE_COPY.heading).toBe(WEB.business.fairPrice['heading']);
    expect(FAIR_PRICE_COPY.explainer).toBe(WEB.business.fairPrice['explainer']);
    expect(FAIR_PRICE_COPY.requestQuote).toBe(WEB.business.fairPrice['requestQuote']);
    const web = WEB.settings.dataLicensing;
    for (const key of ['title', 'description', 'label', 'afterwards'] as const) {
      expect(DATA_LICENSING_COPY[key]).toBe(web[key]);
    }
    for (const state of DATA_LICENSING_CONSENT_STATES) {
      expect(DATA_LICENSING_STATE_WORDS[state]).toBe(web.states[state]);
    }
  });
});
