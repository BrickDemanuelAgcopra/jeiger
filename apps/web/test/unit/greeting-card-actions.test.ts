/**
 * The greeting card actions (TASK-176 · `EVT-17`; PRD §12 q1285): the form
 * becomes one write (a preset or a hue, never both; "none" artwork is null),
 * a new card goes to its page, a refusal lands on the field the API names,
 * and the CSRF token is checked first. The shared read sends no session.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.fn();
const assertCsrf = vi.fn();
const redirect = vi.fn((path: string) => {
  throw new Error(`NEXT_REDIRECT ${path}`);
});

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: (path: string) => redirect(path) }));
vi.mock('@/lib/server/session', () => ({ accessToken: async () => 'token' }));
vi.mock('@/lib/server/bff', () => ({ forwardedFromHeaders: async () => ({}) }));
vi.mock('@/lib/server/csrf', async () => {
  class CsrfError extends Error {}
  return {
    CSRF_FIELD: '_csrf',
    CsrfError,
    assertSameOrigin: async () => undefined,
    assertCsrf: (...args: unknown[]) => assertCsrf(...args),
  };
});
vi.mock('@/lib/server/api-client', async () => {
  const actual =
    await vi.importActual<typeof import('@/lib/server/api-client')>('@/lib/server/api-client');
  return { ApiError: actual.ApiError, apiFetch: (...args: unknown[]) => apiFetch(...args) };
});

const { ApiError } = await import('@/lib/server/api-client');
const { saveGreetingCard, shareGreetingCard } = await import('@/actions/greeting-card.actions');
const { sharedGreetingCard } = await import('@/lib/server/greeting-cards');

const CARD = '5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11';
const VIEW = {
  id: CARD,
  status: 'draft',
  art: null,
  palette: null,
  customHue: 120,
  background: '#123456',
  accent: '#654321',
  foreground: '#ffffff',
  font: 'script',
  effect: 'snow',
  message: 'Hi',
  toName: null,
  fromName: null,
  sharedAt: null,
  updatedAt: '2026-10-24T10:00:00.000Z',
};

function form(entries: Record<string, string>): FormData {
  const data = new FormData();
  data.set('_csrf', 'ok');
  for (const [key, value] of Object.entries(entries)) data.set(key, value);
  return data;
}

beforeEach(() => {
  apiFetch.mockReset();
  assertCsrf.mockReset();
  redirect.mockClear();
});

describe('the greeting card actions', () => {
  it('writes a custom hue without a palette, and no artwork as null, then opens the new card', async () => {
    apiFetch.mockResolvedValueOnce(VIEW);
    await expect(
      saveGreetingCard(
        undefined,
        form({
          art: 'none',
          colourKind: 'hue',
          palette: 'sunset',
          customHue: '120',
          font: 'script',
          effect: 'snow',
          message: '  Hi  ',
          toName: '',
          fromName: '',
        }),
      ),
    ).rejects.toThrow(`NEXT_REDIRECT /cards/${CARD}`);
    expect(apiFetch.mock.calls[0]?.[0]).toMatchObject({
      method: 'POST',
      path: '/greeting-cards',
      body: {
        art: null,
        palette: null,
        customHue: 120,
        font: 'script',
        effect: 'snow',
        message: 'Hi',
        toName: null,
        fromName: null,
      },
    });
  });

  it('edits in place, and puts a refusal on the field the API names', async () => {
    apiFetch.mockRejectedValueOnce(
      new ApiError(422, {
        code: 'validation_failed',
        message: 'This card can’t be shared as written. Reword it and try again.',
        fieldErrors: [],
        details: { field: 'message' },
      }),
    );
    const result = await saveGreetingCard(
      undefined,
      form({
        id: CARD,
        art: 'rocket',
        colourKind: 'palette',
        palette: 'midnight',
        font: 'classic',
        effect: 'none',
        message: 'x',
      }),
    );
    expect(apiFetch.mock.calls[0]?.[0]).toMatchObject({
      method: 'PATCH',
      path: `/greeting-cards/${CARD}`,
      body: { art: 'rocket', palette: 'midnight', customHue: null },
    });
    expect(result).toMatchObject({ ok: false, fieldErrors: [{ path: 'message' }] });
    expect(redirect).not.toHaveBeenCalled();
  });

  it('shares at the card’s own path and gives back the link; checks the CSRF token first', async () => {
    apiFetch.mockResolvedValueOnce({ url: `https://jeiger.com/c?t=${'a'.repeat(43)}` });
    expect(await shareGreetingCard(undefined, form({ id: CARD }))).toMatchObject({
      ok: true,
      data: { url: expect.stringContaining('/c?t=') },
    });
    expect(apiFetch.mock.calls[0]?.[0]).toMatchObject({
      method: 'POST',
      path: `/greeting-cards/${CARD}/share`,
    });

    const { CsrfError } = await import('@/lib/server/csrf');
    assertCsrf.mockRejectedValueOnce(new CsrfError('This form has expired. Reload the page.'));
    expect(await shareGreetingCard(undefined, form({ id: CARD }))).toMatchObject({
      ok: false,
      code: 'forbidden',
    });
    expect(apiFetch).toHaveBeenCalledTimes(1);
  });

  it('reads a shared card with no session, and nothing for a token of the wrong shape', async () => {
    const token = 'b'.repeat(43);
    apiFetch.mockResolvedValueOnce({
      art: null,
      background: '#123456',
      accent: '#654321',
      foreground: '#ffffff',
      font: 'script',
      effect: 'snow',
      message: 'Hi',
      toName: null,
      fromName: null,
    });
    expect((await sharedGreetingCard(token))?.message).toBe('Hi');
    expect(apiFetch.mock.calls[0]?.[0]).toEqual({
      path: `/greeting-cards/shared?t=${token}`,
      forward: {},
    });
    expect(await sharedGreetingCard('short')).toBeNull();
    expect(apiFetch).toHaveBeenCalledTimes(1);
  });
});
