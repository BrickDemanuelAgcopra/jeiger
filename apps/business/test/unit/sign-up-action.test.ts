/**
 * `signUpAction` (TASK-198, `AUTH-1`; PRD §12 q1305): the business site
 * registers through the same `POST /auth/register` as the consumer site, signs
 * the new account in and sends it to `/start`; a 409 becomes the one sentence
 * with the `email_taken` code, and nothing is sent when the form or the CSRF
 * check fails.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ csrfOk: true, written: [] as unknown[] }));
const apiFetch = vi.fn();
const redirect = vi.fn((to: string) => {
  throw new Error(`NEXT_REDIRECT ${to}`);
});

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({ redirect }));
vi.mock('@/lib/server/bff', () => ({ forwardedFromHeaders: async () => ({}) }));
vi.mock('@/lib/server/session', () => ({
  writeSession: async (session: unknown) => {
    state.written.push(session);
  },
}));
vi.mock('@/lib/server/csrf', async () => {
  const actual = await vi.importActual<typeof import('@/lib/server/csrf')>('@/lib/server/csrf');
  return {
    ...actual,
    assertSameOrigin: async () => {
      if (!state.csrfOk) throw new actual.CsrfError();
    },
    assertCsrf: async () => {
      if (!state.csrfOk) throw new actual.CsrfError();
    },
  };
});
vi.mock('@/lib/server/api-client', async () => {
  const actual =
    await vi.importActual<typeof import('@/lib/server/api-client')>('@/lib/server/api-client');
  return { ...actual, apiFetch };
});

const { signUpAction } = await import('@/actions/sign-up.actions');
const { ApiError } = await import('@/lib/server/api-client');
const { EMAIL_TAKEN } = await import('@/lib/sign-up');

function formOf(entries: Record<string, string>): FormData {
  const form = new FormData();
  for (const [name, value] of Object.entries(entries)) form.append(name, value);
  return form;
}

const typed = {
  _csrf: 'csrf',
  displayName: 'Harbour Owner',
  email: 'owner@example.com',
  password: 'Correct-Horse-Battery-9!',
};

describe('signUpAction', () => {
  beforeEach(() => {
    state.csrfOk = true;
    state.written = [];
    apiFetch.mockReset();
    redirect.mockClear();
  });

  it('registers through POST /auth/register, signs in and goes to /start', async () => {
    const session = { accessToken: 'a', refreshToken: 'r' };
    apiFetch.mockResolvedValueOnce(session);

    await expect(signUpAction(undefined, formOf(typed))).rejects.toThrow('NEXT_REDIRECT /start');

    expect(apiFetch).toHaveBeenCalledOnce();
    const request = apiFetch.mock.calls[0]?.[0] as { method: string; path: string; body: unknown };
    expect(request.method).toBe('POST');
    expect(request.path).toBe('/auth/register');
    expect(request.body).toEqual({
      email: 'owner@example.com',
      password: 'Correct-Horse-Battery-9!',
      displayName: 'Harbour Owner',
      device: { platform: 'web' },
    });
    expect(state.written).toEqual([session]);
  });

  it('turns a 409 into the one sentence, with the email_taken code', async () => {
    apiFetch.mockRejectedValueOnce(
      new ApiError(409, {
        code: 'conflict',
        message: 'An account with that email address already exists.',
        fieldErrors: [],
      } as never),
    );

    const result = await signUpAction(undefined, formOf(typed));

    expect(result).toMatchObject({
      ok: false,
      code: EMAIL_TAKEN,
      message: 'You already have a JEIGER account with this email. Sign in with that account.',
    });
    expect(state.written).toEqual([]);
    expect(redirect).not.toHaveBeenCalled();
  });

  it('sends nothing for a form the schema refuses, or a failed CSRF check', async () => {
    const refused = await signUpAction(undefined, formOf({ ...typed, email: 'not-an-email' }));
    expect(refused.ok).toBe(false);

    state.csrfOk = false;
    const forbidden = await signUpAction(undefined, formOf(typed));
    expect(forbidden).toMatchObject({ ok: false, code: 'forbidden' });

    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('passes the CAPTCHA token beside the schema, as the consumer register does', async () => {
    apiFetch.mockResolvedValueOnce({ accessToken: 'a', refreshToken: 'r' });

    await expect(
      signUpAction(undefined, formOf({ ...typed, captchaToken: 'captcha-token' })),
    ).rejects.toThrow('NEXT_REDIRECT /start');

    const request = apiFetch.mock.calls[0]?.[0] as { body: Record<string, unknown> };
    expect(request.body['captchaToken']).toBe('captcha-token');
  });
});
