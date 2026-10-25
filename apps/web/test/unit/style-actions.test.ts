/**
 * Saving an Invitation Style (TASK-172 · `EVT-15`): the form is read into the
 * contracts' own schema first, so "a preset and a hue" never reaches the API,
 * and a good form is one `PUT` with exactly the body the API takes.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.fn();

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/server/session', () => ({ accessToken: async () => 'token' }));
vi.mock('@/lib/server/bff', () => ({ forwardedFromHeaders: async () => ({}) }));
vi.mock('@/lib/server/csrf', async () => {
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

const { saveInvitationStyle } = await import('@/actions/style.actions');

const EVENT = '5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11';

function form(entries: Record<string, string>): FormData {
  const data = new FormData();
  data.set('csrf', 'ok');
  data.set('eventId', EVENT);
  for (const [key, value] of Object.entries(entries)) data.set(key, value);
  return data;
}

beforeEach(() => {
  apiFetch.mockReset();
  apiFetch.mockResolvedValue({});
});

describe('saveInvitationStyle', () => {
  it('puts the parsed style, blanks as nulls', async () => {
    const result = await saveInvitationStyle(
      undefined,
      form({
        templateId: '',
        posterMediaId: '',
        palette: 'ocean',
        customHue: '',
        font: 'modern',
        effect: 'snow',
      }),
    );
    expect(result).toEqual({ ok: true, data: null });
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'PUT',
        path: `/events/${EVENT}/invitation-style`,
        body: {
          templateId: null,
          posterMediaId: null,
          palette: 'ocean',
          customHue: null,
          font: 'modern',
          effect: 'snow',
        },
      }),
    );
  });

  it('refuses a preset and a hue together, before calling anything', async () => {
    const result = await saveInvitationStyle(
      undefined,
      form({ palette: 'ocean', customHue: '200', font: 'modern', effect: 'none' }),
    );
    expect(result.ok).toBe(false);
    expect(apiFetch).not.toHaveBeenCalled();
  });
});
