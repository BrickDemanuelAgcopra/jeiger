/**
 * PRD §12 q450 — the product card's *Create Event ▸ Date Event* names the
 * invitee by their match.
 *
 * - `dateInvitees` offers the viewer's **active** matches, named, and nothing
 *   when the read is refused (Date Mode off) — the card then opens the draft as
 *   it always did.
 * - `createEventDraft` sends `{ fromProductId, type: 'date', matchId }`
 *   together, and never a `matchId` on a Meetup (the contracts schema refuses
 *   it before anything is sent).
 * - The dialog's buttons choose a match or *Someone else*.
 */

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import en from '../../messages/en.json';

const apiFetch = vi.fn();
const matches = vi.fn();
const profile = vi.fn();

vi.mock('@/lib/server/session', () => ({ accessToken: async () => 'token' }));
vi.mock('@/lib/server/bff', () => ({ forwardedFromHeaders: async () => ({}) }));
vi.mock('@/lib/server/csrf', () => {
  class CsrfError extends Error {}
  return {
    CSRF_FIELD: 'csrf',
    CsrfError,
    assertSameOrigin: async () => undefined,
    assertCsrf: async () => undefined,
  };
});
vi.mock('@/lib/server/api-client', async () => {
  const actual =
    await vi.importActual<typeof import('@/lib/server/api-client')>('@/lib/server/api-client');
  return { ApiError: actual.ApiError, apiFetch: (...args: unknown[]) => apiFetch(...args) };
});
vi.mock('@/lib/server/dating', () => ({
  matches: (...args: unknown[]) => matches(...args),
  isRefused: (value: unknown) => typeof value === 'object' && value !== null && 'refused' in value,
}));
vi.mock('@/lib/server/profile', () => ({ profile: (...args: unknown[]) => profile(...args) }));

const { createEventDraft, dateInvitees } = await import('@/actions/product.actions');
const { DateInviteeDialog } = await import('@/components/feed/date-invitee-dialog');

const PRODUCT = '9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f';
const MATCH_A = '1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c81';
const MATCH_B = '1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c82';
const MATCH_C = '1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c83';

function form(entries: Record<string, string>): FormData {
  const data = new FormData();
  data.set('csrf', 'ok');
  for (const [key, value] of Object.entries(entries)) data.set(key, value);
  return data;
}

beforeEach(() => {
  apiFetch.mockReset();
  matches.mockReset();
  profile.mockReset();
});
afterEach(cleanup);

describe('createEventDraft (q450)', () => {
  it('sends the product and the match together for a Date Event', async () => {
    apiFetch.mockResolvedValueOnce({ id: 'draft-1' }).mockResolvedValueOnce({});
    const outcome = await createEventDraft(
      undefined,
      form({ productId: PRODUCT, type: 'date', matchId: MATCH_A }),
    );
    expect(outcome.ok).toBe(true);
    expect(apiFetch.mock.calls[0]?.[0]).toMatchObject({
      method: 'POST',
      path: '/events/drafts',
      body: { fromProductId: PRODUCT, type: 'date', matchId: MATCH_A },
    });
  });

  it('sends no match when the card chose Someone else', async () => {
    apiFetch.mockResolvedValueOnce({ id: 'draft-1' }).mockResolvedValueOnce({});
    await createEventDraft(undefined, form({ productId: PRODUCT, type: 'date' }));
    expect(apiFetch.mock.calls[0]?.[0]).toMatchObject({
      body: { fromProductId: PRODUCT, type: 'date' },
    });
    expect(apiFetch.mock.calls[0]?.[0].body).not.toHaveProperty('matchId');
  });

  it('refuses a match on a Meetup before anything is sent', async () => {
    const outcome = await createEventDraft(
      undefined,
      form({ productId: PRODUCT, type: 'meetup', matchId: MATCH_A }),
    );
    expect(outcome.ok).toBe(false);
    expect(apiFetch).not.toHaveBeenCalled();
  });
});

describe('dateInvitees (q450)', () => {
  it('offers the active matches, named, in the API order', async () => {
    matches.mockResolvedValue({
      items: [
        { id: MATCH_A, otherUserId: 'u-a', status: 'active' },
        { id: MATCH_B, otherUserId: 'u-b', status: 'expired' },
        { id: MATCH_C, otherUserId: 'u-c', status: 'active' },
      ],
      nextCursor: null,
    });
    profile.mockImplementation(async (id: string) =>
      id === 'u-a' ? { displayName: 'Ada' } : { displayName: null },
    );
    expect(await dateInvitees()).toStrictEqual([
      { matchId: MATCH_A, name: 'Ada' },
      { matchId: MATCH_C, name: null },
    ]);
  });

  it('offers nothing when the read is refused or missing', async () => {
    matches.mockResolvedValueOnce({ refused: true, status: 403, reason: 'mode', message: 'x' });
    expect(await dateInvitees()).toStrictEqual([]);
    matches.mockResolvedValueOnce(null);
    expect(await dateInvitees()).toStrictEqual([]);
  });
});

describe('DateInviteeDialog (q450)', () => {
  it('chooses a match, or Someone else', () => {
    const onChoose = vi.fn();
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <DateInviteeDialog
          choice={{
            productId: PRODUCT,
            productName: 'Cake',
            invitees: [
              { matchId: MATCH_A, name: 'Ada' },
              { matchId: MATCH_C, name: null },
            ],
          }}
          pending={false}
          onChoose={onChoose}
          onOpenChange={() => undefined}
        />
      </NextIntlClientProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'With Ada' }));
    expect(onChoose).toHaveBeenLastCalledWith(PRODUCT, MATCH_A);
    fireEvent.click(screen.getByRole('button', { name: en.feed.dateInvitee.withUnnamedMatch }));
    expect(onChoose).toHaveBeenLastCalledWith(PRODUCT, MATCH_C);
    fireEvent.click(screen.getByRole('button', { name: en.feed.dateInvitee.someoneElse }));
    expect(onChoose).toHaveBeenLastCalledWith(PRODUCT, undefined);
  });
});
