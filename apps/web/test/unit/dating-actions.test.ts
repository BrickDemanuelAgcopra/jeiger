/**
 * P72's dating Server Actions at their seams (`actions/dating.actions.ts`,
 * `actions/messaging.actions.ts`' extras).
 *
 * - A swipe sends exactly the contracts body, and a quota refusal reaches the
 *   form as `code: 'quota'` with the API's `resetsAt` — the step, not the text.
 * - A `can()` refusal keeps its step (`plan`), so the form can draw the upgrade
 *   notice rather than a bare error.
 * - Suggest a Date posts `{ type: 'date', matchId }` and navigates to the draft.
 * - Advanced filters are assembled from `adv.*` controls into the record shape.
 * - A chat extra reaches the API as parsed ids and keys, and a smuggled URL does
 *   not; a Review Before You Send warning comes back as `review_warn`.
 * - Nothing is sent without the CSRF check.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.fn();
const assertCsrf = vi.fn();

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
const redirect = vi.fn((to: string) => {
  throw new Error(`NEXT_REDIRECT ${to}`);
});
vi.mock('next/navigation', () => ({ redirect: (to: string) => redirect(to) }));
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
  return { ApiError: actual.ApiError, apiFetch: (...args: unknown[]) => apiFetch(...args) };
});

const { ApiError } = await import('@/lib/server/api-client');
const { backtrack, saveAdvancedFilters, suggestDate, swipe } =
  await import('@/actions/dating.actions');
const { sendMessage } = await import('@/actions/messaging.actions');

const TARGET = '9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f';
const MATCH = '5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11';
const CONVERSATION = '7a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d';

function form(entries: Record<string, string | readonly string[]>): FormData {
  const data = new FormData();
  data.set('csrf', 'ok');
  for (const [key, value] of Object.entries(entries)) {
    if (typeof value === 'string') data.set(key, value);
    else for (const item of value) data.append(key, item);
  }
  return data;
}

beforeEach(() => {
  apiFetch.mockReset();
  assertCsrf.mockReset();
  redirect.mockClear();
});

describe('swipe', () => {
  it('posts the contracts body and returns the result', async () => {
    apiFetch.mockResolvedValueOnce({ targetId: TARGET, action: 'like', mutual: true });
    const result = await swipe(undefined, form({ targetId: TARGET, action: 'like' }));

    expect(result.ok).toBe(true);
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: '/me/dating/swipes',
        body: { targetId: TARGET, action: 'like' },
        accessToken: 'token',
      }),
    );
  });

  it('turns a quota refusal into code "quota" with the reset instant', async () => {
    apiFetch.mockRejectedValueOnce(
      new ApiError(403, {
        code: 'forbidden',
        message: 'You have used today’s likes.',
        fieldErrors: [],
        details: { reason: 'quota', resetsAt: '2026-09-19T00:00:00.000Z' },
      }),
    );
    const result = await swipe(undefined, form({ targetId: TARGET, action: 'like' }));

    expect(result).toMatchObject({
      ok: false,
      code: 'quota',
      message: 'You have used today’s likes.',
      details: { resetsAt: '2026-09-19T00:00:00.000Z' },
    });
  });

  it('refuses an action the contracts do not know, without calling the API', async () => {
    const result = await swipe(undefined, form({ targetId: TARGET, action: 'superlike' }));
    expect(result.ok).toBe(false);
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('sends nothing when the CSRF check fails', async () => {
    const { CsrfError } = await import('@/lib/server/csrf');
    assertCsrf.mockRejectedValueOnce(new CsrfError('Reload the page.'));
    const result = await swipe(undefined, form({ targetId: TARGET, action: 'like' }));
    expect(result).toMatchObject({ ok: false, code: 'forbidden' });
    expect(apiFetch).not.toHaveBeenCalled();
  });
});

describe('backtrack', () => {
  it('keeps the pipeline step of a refusal', async () => {
    apiFetch.mockRejectedValueOnce(
      new ApiError(403, {
        code: 'forbidden',
        message: 'Upgrade to use Backtrack.',
        fieldErrors: [],
        details: { reason: 'plan' },
      }),
    );
    expect(await backtrack(undefined, form({}))).toMatchObject({ ok: false, code: 'plan' });
  });
});

describe('suggestDate', () => {
  it('opens a date draft for the match and navigates to it', async () => {
    apiFetch.mockResolvedValueOnce({ id: 'd1e2f3a4-b5c6-4d7e-8f9a-0b1c2d3e4f5a' });
    await expect(suggestDate(undefined, form({ matchId: MATCH }))).rejects.toThrow(
      'NEXT_REDIRECT /events/new?draft=d1e2f3a4-b5c6-4d7e-8f9a-0b1c2d3e4f5a',
    );
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: '/events/drafts',
        body: { type: 'date', matchId: MATCH },
      }),
    );
  });

  it('returns a refusal instead of navigating', async () => {
    apiFetch.mockRejectedValueOnce(
      new ApiError(403, {
        code: 'forbidden',
        message: 'Suggest a Date is not available.',
        fieldErrors: [],
        details: { reason: 'flag' },
      }),
    );
    expect(await suggestDate(undefined, form({ matchId: MATCH }))).toMatchObject({
      ok: false,
      code: 'flag',
    });
    expect(redirect).not.toHaveBeenCalled();
  });
});

describe('saveAdvancedFilters', () => {
  it('assembles option lists and number ranges from the adv.* controls', async () => {
    apiFetch.mockResolvedValueOnce({});
    const result = await saveAdvancedFilters(
      undefined,
      form({
        'adv.exercise': ['often', 'sometimes'],
        'adv.height.min': '160',
        'adv.height.max': '190',
        'adv.smoking': '',
      }),
    );

    expect(result.ok).toBe(true);
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'PUT',
        path: '/me/dating/filters/advanced',
        body: {
          filters: { exercise: ['often', 'sometimes'], height: { min: 160, max: 190 } },
        },
      }),
    );
  });
});

describe('sendMessage extras (P71 · SOC-2)', () => {
  it('forwards a parsed extra and the review acknowledgement', async () => {
    apiFetch.mockResolvedValueOnce({ id: 'm1' });
    const result = await sendMessage(
      undefined,
      form({
        conversationId: CONVERSATION,
        clientToken: 'token-12345',
        extra: JSON.stringify({ type: 'gif', gifId: 'abc123' }),
        reviewAcknowledged: 'true',
      }),
    );

    expect(result.ok).toBe(true);
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        path: `/conversations/${CONVERSATION}/messages`,
        body: {
          clientToken: 'token-12345',
          extra: { type: 'gif', gifId: 'abc123' },
          reviewAcknowledged: true,
        },
      }),
    );
  });

  it('refuses an extra that names a URL instead of an id', async () => {
    const result = await sendMessage(
      undefined,
      form({
        conversationId: CONVERSATION,
        extra: JSON.stringify({ type: 'gif', gifId: 'x', url: 'https://evil.example/x.gif' }),
      }),
    );
    expect(result.ok).toBe(false);
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('reports Review Before You Send’s warning by its reason', async () => {
    apiFetch.mockRejectedValueOnce(
      new ApiError(422, {
        // What the API's filter labels a 422 today (PRD §12 q433); the reason is what counts.
        code: 'internal_error',
        message: 'This message may come across as hurtful.',
        fieldErrors: [],
        details: { reason: 'review_warn' },
      }),
    );
    const result = await sendMessage(undefined, form({ conversationId: CONVERSATION, body: 'hm' }));
    expect(result).toMatchObject({ ok: false, code: 'review_warn' });
  });
});
