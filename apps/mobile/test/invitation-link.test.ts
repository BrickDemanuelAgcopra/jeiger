/**
 * The invitation link, end to end through the parts a device cannot show
 * (P56 · `CS-4`, `CS-5`; PDD §12).
 *
 * Three things fail invisibly on a phone and are checked here:
 *
 * - **A link has to become the invitation route with its token intact.** Both
 *   surfaces of it — `jeiger://i/…?t=` from a share sheet, and
 *   `https://jeiger.app/i/…?t=` that the OS hands the app through the
 *   universal-link association — and neither from anybody else's origin.
 * - **A token that is not even the right shape must not become a request.**
 *   `linkInvitation` answers `not_found` without a round trip, so a truncated
 *   link does not spend a rate-limit bucket or log a miss.
 * - **The picker's zone arithmetic** is the one piece of this journey computed
 *   on the device, and the whole of it runs on `Intl.DateTimeFormat.format`
 *   because Hermes has no dependable `formatToParts`.
 */

import { isoToZonedLocal, zonedLocalToIso } from '@jeiger/contracts';

import { APP_SCHEME, pathFromDeepLink } from '@/lib/deep-links';
import { linkInvitation } from '@/lib/api/invitations';

const SITE = 'https://jeiger.test';
const EVENT = '5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11';
/** 43 base64url characters — `INVITATION_TOKEN_LENGTH`. */
const TOKEN = 'A'.repeat(43);

const answer = (status: number, body: Record<string, unknown>): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('an invitation link resolves to the invitation route', () => {
  it('carries the token through both surfaces of the link', () => {
    expect(pathFromDeepLink(`${APP_SCHEME}://i/${EVENT}?t=${TOKEN}`, SITE)).toBe(
      `/i/${EVENT}?t=${TOKEN}`,
    );
    expect(pathFromDeepLink(`${SITE}/i/${EVENT}?t=${TOKEN}`, SITE)).toBe(`/i/${EVENT}?t=${TOKEN}`);
  });

  it('refuses a link from another origin, and a traversal', () => {
    // A push or a pasted URL carrying somebody else's host must not be routed
    // as though it were ours.
    expect(pathFromDeepLink(`https://evil.example/i/${EVENT}?t=${TOKEN}`, SITE)).toBeNull();
    expect(pathFromDeepLink(`${APP_SCHEME}://../../admin`, SITE)).toBeNull();
  });

  it('routes the in-app invitation, which carries no token at all', () => {
    // What a push deep-links to: `DeepLinkTemplateSchema` excludes `?`, so a
    // notification can never carry the credential.
    expect(pathFromDeepLink(`${APP_SCHEME}://events/${EVENT}/invitation`, SITE)).toBe(
      `/events/${EVENT}/invitation`,
    );
  });
});

describe('linkInvitation', () => {
  const fetchMock = jest.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
  });

  it('answers not_found for a missing or malformed token without asking the server', async () => {
    await expect(linkInvitation(EVENT, undefined)).resolves.toEqual({ kind: 'not_found' });
    await expect(linkInvitation(EVENT, 'too-short')).resolves.toEqual({ kind: 'not_found' });
    await expect(linkInvitation(EVENT, `${TOKEN}!`)).resolves.toEqual({ kind: 'not_found' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends no Authorization header — the link is the identity', async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ code: 'not_found', message: 'no' }), {
        status: 404,
        headers: { 'content-type': 'application/json' },
      }),
    );

    await expect(linkInvitation(EVENT, TOKEN)).resolves.toEqual({ kind: 'not_found' });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const headers = (init.headers ?? {}) as Record<string, string>;
    expect(Object.keys(headers).map((key) => key.toLowerCase())).not.toContain('authorization');
  });

  it('keeps the meaning of each refusal: spent is not the same as forged', async () => {
    fetchMock.mockResolvedValueOnce(
      answer(409, {
        code: 'conflict',
        message: 'This invitation link has already been used.',
        details: { reason: 'invitation_used' },
      }),
    );
    await expect(linkInvitation(EVENT, TOKEN)).resolves.toEqual({ kind: 'used' });

    /*
     * The 410 body is what `AllExceptionsFilter` actually produces today, and
     * `code` is the odd part: `CODE_BY_STATUS` has no entry for `GONE`, so an
     * expired invitation is labelled `internal_error` even though its message
     * and `details` come through intact. That is why both this client and
     * `apps/web` branch on the **status** here rather than on `code`, against
     * the filter's own header rule. Recorded in PRD §12 (q325) — `ERROR_CODES`
     * has no `gone` member to map it to, so the fix is a wire-contract decision
     * rather than a line in a table.
     */
    fetchMock.mockResolvedValueOnce(
      answer(410, {
        code: 'internal_error',
        message: 'This invitation has expired.',
        details: { reason: 'invitation_expired', expiresAt: '2026-09-01T00:00:00.000Z' },
      }),
    );
    await expect(linkInvitation(EVENT, TOKEN)).resolves.toEqual({
      kind: 'expired',
      expiresAt: '2026-09-01T00:00:00.000Z',
    });
  });
});

describe('the picker’s zone arithmetic, on format() alone', () => {
  /*
   * `DateTimeField` seeds the native picker from `isoToZonedLocal` and converts
   * its answer back with `zonedLocalToIso`, both in the *event's* zone. If those
   * two disagree, a participant abroad proposes an hour nobody meant — and the
   * failure is invisible in a simulator running UTC.
   */
  it('round-trips a wall clock in a zone that is not the device’s', () => {
    for (const zone of ['Europe/London', 'America/Los_Angeles', 'Asia/Kathmandu']) {
      const local = { date: '2026-10-03', time: '19:00' };
      const iso = zonedLocalToIso(local, zone);
      // Jest's `expect` takes one argument, so the zone goes in the value.
      expect({ zone, defined: iso !== undefined }).toEqual({ zone, defined: true });
      expect({ zone, local: isoToZonedLocal(iso ?? '', zone) }).toEqual({ zone, local });
    }
  });

  it('holds across the day the clocks change', () => {
    // 25 October 2026: BST ends at 02:00 local, so 12:00 that day is GMT.
    expect(zonedLocalToIso({ date: '2026-10-25', time: '12:00' }, 'Europe/London')).toBe(
      '2026-10-25T12:00:00.000Z',
    );
    // And the evening before it is still BST.
    expect(zonedLocalToIso({ date: '2026-10-24', time: '19:00' }, 'Europe/London')).toBe(
      '2026-10-24T18:00:00.000Z',
    );
  });

  it('reads midnight as 00, which an h24 fallback would get wrong', () => {
    expect(isoToZonedLocal('2026-06-30T14:30:00.000Z', 'Australia/Sydney')).toEqual({
      date: '2026-07-01',
      time: '00:30',
    });
  });
});
