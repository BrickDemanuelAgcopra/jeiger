/**
 * P69 · `DATE-6` — reading a Share Date link.
 *
 * The link is the identity, so the read goes out **without a session**, and
 * each of the API's answers becomes one kind the page says as a sentence:
 * 404 (and a token that is not even shaped like one, which is never sent) is
 * `not_found`; a 410 is `revoked` or `expired` by the envelope's `reason`.
 * A payload that is not the contracts shape is an error, never a page.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.fn();

vi.mock('server-only', () => ({}));
vi.mock('@/lib/server/bff', () => ({ forwardedFromHeaders: async () => ({}) }));
vi.mock('@/lib/server/api-client', async () => {
  const actual =
    await vi.importActual<typeof import('@/lib/server/api-client')>('@/lib/server/api-client');
  return { ApiError: actual.ApiError, apiFetch: (...args: unknown[]) => apiFetch(...args) };
});

const { ApiError } = await import('@/lib/server/api-client');
const { sharedDateByLink } = await import('@/lib/server/share-date');

const TOKEN = 'A'.repeat(43);
const VIEW = {
  status: 'confirmed',
  title: 'Dinner',
  sharerName: 'Alex',
  matchName: 'Sam',
  startsAt: '2026-10-02T19:00:00.000Z',
  durationMin: 120,
  timezone: 'Europe/Berlin',
  online: false,
  venue: { name: 'Café Luna', address: 'Torstraße 1, 10119 Berlin, DE' },
  address: null,
  updatedAt: '2026-10-01T10:00:00.000Z',
  expiresAt: '2026-10-03T21:00:00.000Z',
};

const refusal = (status: number, reason?: string) =>
  new ApiError(status, {
    code: 'x',
    message: 'x',
    ...(reason === undefined ? {} : { details: { reason } }),
  } as never);

describe('sharedDateByLink', () => {
  beforeEach(() => apiFetch.mockReset());

  it('reads the link without a session and returns the parsed view', async () => {
    apiFetch.mockResolvedValue(VIEW);

    await expect(sharedDateByLink(TOKEN)).resolves.toEqual({ kind: 'ok', view: VIEW });
    const [request] = apiFetch.mock.calls[0] as [{ path: string; accessToken?: string }];
    expect(request.path).toBe(`/share-date?t=${TOKEN}`);
    expect(request.accessToken).toBeUndefined();
  });

  it('never sends a missing or malformed token', async () => {
    await expect(sharedDateByLink(undefined)).resolves.toEqual({ kind: 'not_found' });
    await expect(sharedDateByLink('short')).resolves.toEqual({ kind: 'not_found' });
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('tells a forged link, a revoked one and an expired one apart', async () => {
    apiFetch.mockRejectedValueOnce(refusal(404, 'share_not_found'));
    await expect(sharedDateByLink(TOKEN)).resolves.toEqual({ kind: 'not_found' });
    apiFetch.mockRejectedValueOnce(refusal(410, 'share_revoked'));
    await expect(sharedDateByLink(TOKEN)).resolves.toEqual({ kind: 'revoked' });
    apiFetch.mockRejectedValueOnce(refusal(410, 'share_expired'));
    await expect(sharedDateByLink(TOKEN)).resolves.toEqual({ kind: 'expired' });
  });

  it('refuses a shape it does not recognise, and rethrows anything else', async () => {
    apiFetch.mockResolvedValueOnce({ ...VIEW, onlineUrl: 'https://meet.example' });
    await expect(sharedDateByLink(TOKEN)).rejects.toThrow(/does not recognise/u);
    apiFetch.mockRejectedValueOnce(refusal(500));
    await expect(sharedDateByLink(TOKEN)).rejects.toBeInstanceOf(ApiError);
  });
});

/*
 * P75: the page's formatter. P72 combined `dateStyle`/`timeStyle` with
 * `timeZoneName`, which ECMA-402 forbids — every render threw.
 */
describe('formatZonedMoment (P75)', () => {
  it('writes the moment in the date’s zone and names the zone, without throwing', async () => {
    const { formatZonedMoment } = await import('@/lib/share-date-view');
    const at = '2026-10-02T23:30:00.000Z';
    const full = formatZonedMoment(at, 'America/Toronto', 'en', 'full');
    expect(full).toContain('Friday');
    expect(full).toContain('October 2, 2026');
    expect(full).toMatch(/7:30\s?PM/u);
    expect(full).toMatch(/EDT/u);
    expect(formatZonedMoment(at, 'Europe/London', 'en', 'medium')).toMatch(
      /Oct 3, 2026.*12:30\s?AM.*GMT\+1/u,
    );
  });
});
