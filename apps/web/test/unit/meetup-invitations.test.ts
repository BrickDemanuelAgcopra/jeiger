/**
 * Inviting a Meetup's guests by email, on the web (TASK-174 · `NOT-3`; PRD §12
 * q1277–q1279):
 *
 * - the invitation link `/events/:id/rsvp?t=` is public, keeps the token as
 *   the page's `HttpOnly` guest-pass cookie and lands on the event page with
 *   nothing in the address bar; a token of the wrong shape sets nothing;
 * - the actions: a typed list goes as JSON, a file as multipart; the send
 *   carries the page's key; "copy" and "new link" are their own paths; every
 *   one checks the CSRF token first;
 * - the share QR relay answers the API's picture as a download, or a 404.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const jar = new Map<string, { value: string; options: Record<string, unknown> }>();
const store = {
  get: (name: string) => {
    const kept = jar.get(name);
    return kept === undefined ? undefined : { name, value: kept.value };
  },
  set: vi.fn((name: string, value: string, options: Record<string, unknown>) => {
    jar.set(name, { value, options });
  }),
};
const apiFetch = vi.fn();
const rawApiFetch = vi.fn();
const assertCsrf = vi.fn();

vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({ cookies: async () => store }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/server/env', () => ({
  serverEnv: () => ({ NEXT_PUBLIC_SITE_URL: 'https://jeiger.com' }),
}));
vi.mock('@/lib/server/session', () => ({ accessToken: async () => 'token' }));
vi.mock('@/lib/server/bff', () => ({ forwardedFromHeaders: async () => ({}) }));
vi.mock('@/lib/server/csrf', async () => {
  class CsrfError extends Error {}
  return {
    CSRF_FIELD: 'csrf',
    CsrfError,
    assertSameOrigin: async () => undefined,
    assertCsrf: (...args: unknown[]) => assertCsrf(...args),
  };
});
vi.mock('@/lib/server/api-client', async () => {
  const actual =
    await vi.importActual<typeof import('@/lib/server/api-client')>('@/lib/server/api-client');
  return {
    ApiError: actual.ApiError,
    apiFetch: (...args: unknown[]) => apiFetch(...args),
    rawApiFetch: (...args: unknown[]) => rawApiFetch(...args),
  };
});

const { GET: rsvpLink } = await import('@/app/(consumer)/events/[eventId]/rsvp/route');
const { GUEST_PASS_COOKIE } = await import('@/lib/server/meetup-guests');
const { isPublicPath } = await import('@/lib/routes');
const { meetupGuestLink, previewMeetupInvitations, resendMeetupInvitation, sendMeetupInvitations } =
  await import('@/actions/meetup-invitations.actions');
const { shareQrResponse } = await import('@/lib/server/event-share-qr');

const EVENT = '5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11';
const GUEST = '1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d';
const TOKEN = 'A'.repeat(21) + '_-' + 'b'.repeat(20);

function form(entries: Record<string, string | Blob>): FormData {
  const data = new FormData();
  data.set('csrf', 'ok');
  data.set('eventId', EVENT);
  for (const [key, value] of Object.entries(entries)) data.set(key, value);
  return data;
}

beforeEach(() => {
  jar.clear();
  store.set.mockClear();
  apiFetch.mockReset();
  rawApiFetch.mockReset();
  assertCsrf.mockReset();
});

describe('the invitation link', () => {
  const open = (query: string) =>
    rsvpLink(new Request(`https://jeiger.com/events/${EVENT}/rsvp${query}`), {
      params: Promise.resolve({ eventId: EVENT }),
    });

  it('is public, keeps the token in the event’s HttpOnly cookie, and lands on the bare page', async () => {
    expect(isPublicPath(`/events/${EVENT}/rsvp`)).toBe(true);
    expect(isPublicPath(`/events/${EVENT}/edit`)).toBe(false);
    const response = await open(`?t=${TOKEN}`);
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe(`/events/${EVENT}`);
    expect(response.headers.get('referrer-policy')).toBe('no-referrer');
    expect(response.headers.get('cache-control')).toBe('no-store');
    const kept = jar.get(GUEST_PASS_COOKIE);
    expect(kept?.value).toBe(TOKEN);
    expect(kept?.options).toMatchObject({ httpOnly: true, path: `/events/${EVENT}` });
  });

  it('sets nothing for a token of the wrong shape, and still lands on the page', async () => {
    for (const query of ['', '?t=short', `?t=${TOKEN}x`, `?t=${'%3C'.repeat(15)}`]) {
      const response = await open(query);
      expect(response.headers.get('location')).toBe(`/events/${EVENT}`);
    }
    expect(store.set).not.toHaveBeenCalled();
  });
});

describe('the invitation actions', () => {
  it('previews typed lines as JSON', async () => {
    apiFetch.mockResolvedValueOnce({ rows: [], problems: [], remaining: 500 });
    const result = await previewMeetupInvitations(undefined, form({ text: 'ana@example.com' }));
    expect(result).toEqual({ ok: true, data: { rows: [], problems: [], remaining: 500 } });
    expect(apiFetch.mock.calls[0]?.[0]).toMatchObject({
      method: 'POST',
      path: `/events/${EVENT}/guests/invitations/preview`,
      body: { text: 'ana@example.com' },
      accessToken: 'token',
    });
  });

  it('passes a file on as multipart, untouched, and refuses an empty form before calling', async () => {
    rawApiFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ rows: [], problems: [], remaining: 3 }), { status: 200 }),
    );
    const file = new File(['email\nana@example.com\n'], 'guests.csv', { type: 'text/csv' });
    const result = await previewMeetupInvitations(undefined, form({ file }));
    expect(result.ok).toBe(true);
    const request = rawApiFetch.mock.calls[0]?.[0] as { rawBody: FormData; path: string };
    expect(request.path).toBe(`/events/${EVENT}/guests/invitations/preview`);
    expect(request.rawBody.get('file')).toBeInstanceOf(File);

    const empty = await previewMeetupInvitations(undefined, form({ text: '  ' }));
    expect(empty).toMatchObject({ ok: false, fieldErrors: [{ path: 'text' }] });
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('sends the kept rows with the page’s key, and nothing without one', async () => {
    apiFetch.mockResolvedValueOnce({ sent: 1, sendErrors: 0, problems: [] });
    const rows = JSON.stringify([{ name: 'Ana', email: 'ana@example.com' }]);
    const key = 'a3f1c2d4-5e6f-4a1b-8c2d-3e4f5a6b7c8d';
    expect(await sendMeetupInvitations(undefined, form({ rows, idempotencyKey: key }))).toEqual({
      ok: true,
      data: { sent: 1, sendErrors: 0, problems: [] },
    });
    expect(apiFetch.mock.calls[0]?.[0]).toMatchObject({
      path: `/events/${EVENT}/guests/invitations`,
      body: { rows: [{ name: 'Ana', email: 'ana@example.com' }] },
      idempotencyKey: key,
    });
    expect((await sendMeetupInvitations(undefined, form({ rows }))).ok).toBe(false);
    expect(apiFetch).toHaveBeenCalledTimes(1);
  });

  it('copies, replaces and resends at the guest’s own paths', async () => {
    apiFetch.mockResolvedValue({ url: `https://jeiger.com/events/${EVENT}/rsvp?t=${TOKEN}` });
    await meetupGuestLink(undefined, form({ guestId: GUEST, kind: 'copy' }));
    await meetupGuestLink(undefined, form({ guestId: GUEST, kind: 'new' }));
    apiFetch.mockResolvedValue({ sent: true });
    expect(await resendMeetupInvitation(undefined, form({ guestId: GUEST }))).toEqual({
      ok: true,
      data: { sent: true },
    });
    expect(apiFetch.mock.calls.map(([request]) => request.path)).toEqual([
      `/events/${EVENT}/guests/${GUEST}/link`,
      `/events/${EVENT}/guests/${GUEST}/new-link`,
      `/events/${EVENT}/guests/${GUEST}/resend`,
    ]);
  });

  it('checks the CSRF token first', async () => {
    const { CsrfError } = await import('@/lib/server/csrf');
    assertCsrf.mockRejectedValueOnce(new CsrfError('This form has expired. Reload the page.'));
    expect(await resendMeetupInvitation(undefined, form({ guestId: GUEST }))).toMatchObject({
      ok: false,
      code: 'forbidden',
    });
    expect(apiFetch).not.toHaveBeenCalled();
  });
});

describe('the share QR relay', () => {
  it('answers the API’s picture as a download, and a 404 when there is none', async () => {
    rawApiFetch.mockResolvedValueOnce(
      new Response('<svg/>', { status: 200, headers: { 'content-type': 'image/svg+xml' } }),
    );
    const found = await shareQrResponse(EVENT, 'svg');
    expect(found.status).toBe(200);
    expect(found.headers.get('content-disposition')).toBe('attachment; filename="event-qr.svg"');
    expect(found.headers.get('x-content-type-options')).toBe('nosniff');

    rawApiFetch.mockResolvedValueOnce(new Response(null, { status: 404 }));
    expect((await shareQrResponse(EVENT, 'png')).status).toBe(404);
    expect((await shareQrResponse('not-an-id', 'png')).status).toBe(404);
  });
});
