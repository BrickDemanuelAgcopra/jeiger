/**
 * Bee's two Server Actions (`saveBeeAnswers`, `respondToBee` in
 * `actions/dating.actions.ts`; TASK-105c · `DATE-7`).
 *
 * - The questionnaire is sent as the contracts body built from the controls,
 *   and an API refusal naming `answers.N` comes back keyed by question.
 * - Nothing is sent for an empty form or without the CSRF check.
 * - A response posts `{ response }` to the proposal's own path and parses the
 *   answer with the contracts schema; a refusal keeps its code.
 * - Both re-read the page in place (`revalidatePath` and `refresh()`).
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.fn();
const assertCsrf = vi.fn();
const revalidatePath = vi.fn();
const refresh = vi.fn();

vi.mock('next/cache', () => ({
  revalidatePath: (...args: unknown[]) => revalidatePath(...args),
  refresh: () => refresh(),
}));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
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
const { CsrfError } = await import('@/lib/server/csrf');
const { respondToBee, saveBeeAnswers } = await import('@/actions/dating.actions');

const PROPOSAL = '5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11';
const OTHER = '9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f';

const HOME = {
  offered: true,
  questions: [],
  answers: [{ questionKey: 'weekend', value: ['hike'] }],
  complete: true,
};

const proposal = (overrides: Record<string, unknown> = {}) => ({
  id: PROPOSAL,
  counterpartId: OTHER,
  reason: null,
  rankedBy: 'answers',
  status: 'open',
  myDecision: 'accepted',
  matchId: null,
  expiresAt: '2026-10-07T12:00:00.000Z',
  createdAt: '2026-10-04T12:00:00.000Z',
  ...overrides,
});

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
  revalidatePath.mockReset();
  refresh.mockReset();
});

describe('saveBeeAnswers', () => {
  it('sends the answers the controls hold and re-reads the page', async () => {
    apiFetch.mockResolvedValueOnce(HOME);
    const result = await saveBeeAnswers(
      undefined,
      form({
        'bee.single.weekend': 'hike',
        'bee.multi.cuisines': ['thai', 'mexican'],
        'bee.scale.outdoors': '5',
      }),
    );

    expect(result).toEqual({ ok: true, data: HOME });
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'PUT',
        path: '/me/dating/bee/answers',
        accessToken: 'token',
        body: {
          answers: [
            { questionKey: 'weekend', value: ['hike'] },
            { questionKey: 'cuisines', value: ['thai', 'mexican'] },
            { questionKey: 'outdoors', value: 5 },
          ],
        },
      }),
    );
    expect(revalidatePath).toHaveBeenCalledWith('/dating/bee');
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('sends nothing for an empty form, or for a scale point off the scale', async () => {
    const empty = await saveBeeAnswers(undefined, form({}));
    expect(empty.ok).toBe(false);
    const offScale = await saveBeeAnswers(undefined, form({ 'bee.scale.outdoors': '9' }));
    expect(offScale.ok || offScale.fieldErrors.map((error) => error.path)).toEqual(['outdoors']);
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('puts the API’s refusal of answers.N on that question', async () => {
    apiFetch.mockRejectedValueOnce(
      new ApiError(400, {
        code: 'validation_failed',
        message: 'Those answers do not fit the questions.',
        fieldErrors: [],
        details: {
          reason: 'invalid',
          fieldErrors: [
            { field: 'answers.1', code: 'invalid_answer', message: 'Pick at most three.' },
          ],
        },
      }),
    );
    const result = await saveBeeAnswers(
      undefined,
      form({ 'bee.single.weekend': 'hike', 'bee.multi.cuisines': ['thai', 'mexican'] }),
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message).toBe('Those answers do not fit the questions.');
    expect(result.fieldErrors).toEqual([
      { path: 'cuisines', code: 'invalid_answer', message: 'Pick at most three.' },
    ]);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('keeps a pilot refusal’s step', async () => {
    apiFetch.mockRejectedValueOnce(
      new ApiError(403, {
        code: 'forbidden',
        message: 'Bee is not offered to you.',
        fieldErrors: [],
        details: { reason: 'flag' },
      }),
    );
    const result = await saveBeeAnswers(undefined, form({ 'bee.single.weekend': 'hike' }));
    expect(result.ok || result.code).toBe('flag');
  });

  it('sends nothing when the CSRF check fails', async () => {
    assertCsrf.mockRejectedValueOnce(new CsrfError());
    const result = await saveBeeAnswers(undefined, form({ 'bee.single.weekend': 'hike' }));
    expect(result.ok || result.code).toBe('forbidden');
    expect(apiFetch).not.toHaveBeenCalled();
  });
});

describe('respondToBee', () => {
  it('posts the response to the proposal and parses the answer', async () => {
    apiFetch.mockResolvedValueOnce({ proposal: proposal(), matched: false });
    const result = await respondToBee(
      undefined,
      form({ proposalId: PROPOSAL, response: 'accept' }),
    );

    expect(result).toEqual({ ok: true, data: { proposal: proposal(), matched: false } });
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: `/me/dating/bee/proposals/${PROPOSAL}`,
        body: { response: 'accept' },
      }),
    );
    expect(revalidatePath).toHaveBeenCalledWith('/dating/bee');
    expect(revalidatePath).not.toHaveBeenCalledWith('/dating/matches');
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('re-reads the matches too when the answer made the match', async () => {
    apiFetch.mockResolvedValueOnce({
      proposal: proposal({ status: 'matched', matchId: OTHER }),
      matched: true,
    });
    const result = await respondToBee(
      undefined,
      form({ proposalId: PROPOSAL, response: 'accept' }),
    );
    expect(result.ok && result.data.matched).toBe(true);
    expect(revalidatePath).toHaveBeenCalledWith('/dating/matches');
  });

  it('sends nothing for a made-up id or response', async () => {
    expect((await respondToBee(undefined, form({ proposalId: 'x', response: 'accept' }))).ok).toBe(
      false,
    );
    expect(
      (await respondToBee(undefined, form({ proposalId: PROPOSAL, response: 'maybe' }))).ok,
    ).toBe(false);
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('keeps a conflict’s code and does not re-read', async () => {
    apiFetch.mockRejectedValueOnce(
      new ApiError(409, {
        code: 'conflict',
        message: 'That proposal has expired.',
        fieldErrors: [],
        details: { reason: 'expired' },
      }),
    );
    const result = await respondToBee(
      undefined,
      form({ proposalId: PROPOSAL, response: 'accept' }),
    );
    expect(result.ok || [result.code, result.message]).toEqual([
      'expired',
      'That proposal has expired.',
    ]);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('does not pass on an answer it cannot parse', async () => {
    apiFetch.mockResolvedValueOnce({ proposal: proposal(), matched: false, theirs: 'accepted' });
    const result = await respondToBee(
      undefined,
      form({ proposalId: PROPOSAL, response: 'accept' }),
    );
    expect(result.ok).toBe(false);
  });
});
