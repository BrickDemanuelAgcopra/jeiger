/**
 * The registration form's two writes and its file at their seams (P100j ·
 * TASK-100j; `NET-1`, `RSVP-1`; ADR-139).
 *
 * - `respondToEvent` sends the answers the questions carry, refuses a tampered
 *   list rather than forwarding it, and puts a refusal that names a question
 *   on `answers.<id>` with the problem as its code.
 * - `saveRegistrationForm` sends the questions **with the limits the API holds
 *   now**, not a copy from when the page was drawn, and turns
 *   `details.problems` into errors keyed by question.
 * - `/api/events/:id/answers` relays the export with the session, names the
 *   file itself and words the export policy's 403.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.fn();
const rawApiFetch = vi.fn();

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('@/lib/server/session', () => ({ accessToken: async () => 'token' }));
vi.mock('@/lib/server/bff', () => ({
  forwardedFromHeaders: async () => ({}),
  forwardedFrom: () => ({}),
  unguarded: async <T>(run: () => Promise<T>) => run(),
}));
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
  return {
    ApiError: actual.ApiError,
    apiFetch: (...args: unknown[]) => apiFetch(...args),
    rawApiFetch: (...args: unknown[]) => rawApiFetch(...args),
  };
});

const { ApiError } = await import('@/lib/server/api-client');
const { respondToEvent } = await import('@/actions/event.actions');
const { saveRegistrationForm } = await import('@/actions/attendance.actions');
const { GET: exportAnswers } = await import('@/app/api/events/[eventId]/answers/route');

const EVENT = '5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11';

function form(entries: Record<string, string>): FormData {
  const data = new FormData();
  data.set('csrf', 'ok');
  data.set('eventId', EVENT);
  for (const [key, value] of Object.entries(entries)) data.set(key, value);
  return data;
}

const settings = (questions: unknown[] = []) => ({
  eventId: EVENT,
  capacity: 40,
  opensAt: '2026-09-30T10:00:00.000Z',
  closesAt: '2026-10-20T18:00:00.000Z',
  maxGuests: 2,
  questions,
  restrictedQuestionIds: [],
  headcount: 3,
  placesLeft: 37,
  waitlistEnabled: true,
  waitlistCount: 0,
});

beforeEach(() => {
  apiFetch.mockReset();
  rawApiFetch.mockReset();
});

describe('respondToEvent carries the registration answers', () => {
  it('sends the answers the questions put in the form', async () => {
    apiFetch.mockResolvedValue({});
    const answers = [
      { questionId: 'tel', value: '+44 20 7946 0000' },
      { questionId: 'terms', value: true },
      { questionId: 'topics', value: ['a', 'b'] },
    ];
    const result = await respondToEvent(
      undefined,
      form({ response: 'going', answers: JSON.stringify(answers) }),
    );
    expect(result).toEqual({ ok: true, data: null });
    expect(apiFetch.mock.calls[0]?.[0]).toMatchObject({
      method: 'PUT',
      path: `/events/${EVENT}/rsvp`,
      body: { response: 'going', guests: 0, answers },
    });
  });

  it('sends none when the form carries none, and refuses a list that is not one', async () => {
    apiFetch.mockResolvedValue({});
    await respondToEvent(undefined, form({ response: 'maybe' }));
    expect(apiFetch.mock.calls[0]?.[0]).toMatchObject({ body: { answers: [] } });

    apiFetch.mockReset();
    const tampered = await respondToEvent(
      undefined,
      form({ response: 'going', answers: '[{"questionId":"x","value":{"a":1}}]' }),
    );
    expect(tampered.ok).toBe(false);
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('puts a refusal that names a question on that question, with its problem', async () => {
    apiFetch.mockRejectedValue(
      new ApiError(400, {
        code: 'validation_failed',
        message: 'That is not a phone number.',
        fieldErrors: [],
        details: { reason: 'invalid', field: 'answers', questionId: 'tel', problem: 'not_a_phone' },
      }),
    );
    expect(await respondToEvent(undefined, form({ response: 'going' }))).toMatchObject({
      ok: false,
      fieldErrors: [{ path: 'answers.tel', code: 'not_a_phone' }],
    });

    apiFetch.mockRejectedValue(
      new ApiError(400, {
        code: 'validation_failed',
        message: 'Please agree to continue.',
        fieldErrors: [],
        details: { reason: 'answer_required', questionId: 'terms' },
      }),
    );
    expect(await respondToEvent(undefined, form({ response: 'going' }))).toMatchObject({
      fieldErrors: [{ path: 'answers.terms', code: 'required' }],
    });
  });

  it('leaves every other refusal as it was', async () => {
    apiFetch.mockRejectedValue(
      new ApiError(409, {
        code: 'conflict',
        message: 'This event is full.',
        fieldErrors: [],
        details: { reason: 'capacity_reached' },
      }),
    );
    const result = await respondToEvent(undefined, form({ response: 'going' }));
    expect(result).toMatchObject({ ok: false, message: 'This event is full.', fieldErrors: [] });
  });
});

describe('saveRegistrationForm', () => {
  const question = { id: 'q1', type: 'phone', label: 'Your phone', required: true };

  it('sends the questions with the limits the API holds now', async () => {
    apiFetch.mockResolvedValueOnce(settings()).mockResolvedValueOnce(settings([{ ...question }]));
    const result = await saveRegistrationForm(
      undefined,
      form({ questions: JSON.stringify([question]) }),
    );
    expect(result.ok).toBe(true);
    expect(apiFetch.mock.calls[0]?.[0]).toMatchObject({ path: `/events/${EVENT}/rsvp-settings` });
    expect(apiFetch.mock.calls[0]?.[0]).not.toHaveProperty('method');
    expect(apiFetch.mock.calls[1]?.[0]).toMatchObject({
      method: 'PUT',
      path: `/events/${EVENT}/rsvp-settings`,
      body: {
        capacity: 40,
        maxGuests: 2,
        opensAt: '2026-09-30T10:00:00.000Z',
        closesAt: '2026-10-20T18:00:00.000Z',
        waitlistEnabled: true,
        questions: [question],
      },
    });
  });

  it('turns details.problems into errors keyed by question', async () => {
    apiFetch.mockResolvedValueOnce(settings()).mockRejectedValueOnce(
      new ApiError(400, {
        code: 'validation_failed',
        message: 'That kind of question is not offered.',
        fieldErrors: [],
        details: {
          reason: 'invalid',
          field: 'questions',
          questionId: 'q1',
          problem: 'type_unavailable',
          problems: [
            {
              fieldId: 'q1',
              code: 'type_unavailable',
              message: 'That kind of question is not offered.',
            },
            {
              fieldId: null,
              code: 'too_many_fields',
              message: 'A form may ask at most 1 questions.',
            },
          ],
        },
      }),
    );
    expect(
      await saveRegistrationForm(undefined, form({ questions: JSON.stringify([question]) })),
    ).toMatchObject({
      ok: false,
      code: 'validation_failed',
      fieldErrors: [
        { path: 'questions.q1', code: 'type_unavailable' },
        { path: 'questions', code: 'too_many_fields' },
      ],
    });
  });

  it('keeps a plan refusal’s own sentence, and says when RSVPs are not open', async () => {
    apiFetch.mockResolvedValueOnce(settings()).mockRejectedValueOnce(
      new ApiError(403, {
        code: 'forbidden',
        message: 'Registration forms are part of Organizer Pro.',
        fieldErrors: [],
        details: { reason: 'plan' },
      }),
    );
    expect(
      await saveRegistrationForm(undefined, form({ questions: JSON.stringify([question]) })),
    ).toMatchObject({
      ok: false,
      code: 'plan',
      message: 'Registration forms are part of Organizer Pro.',
    });

    apiFetch.mockReset();
    apiFetch.mockRejectedValueOnce(
      new ApiError(404, { code: 'not_found', message: 'Not found', fieldErrors: [] }),
    );
    expect(
      await saveRegistrationForm(undefined, form({ questions: JSON.stringify([question]) })),
    ).toMatchObject({ ok: false, code: 'rsvp_not_open' });
  });

  it('sends nothing for questions the schema refuses', async () => {
    const result = await saveRegistrationForm(
      undefined,
      form({ questions: JSON.stringify([{ id: 'Bad Id', type: 'text', label: 'x' }]) }),
    );
    expect(result).toMatchObject({ ok: false, code: 'validation_failed' });
    expect(apiFetch).not.toHaveBeenCalled();
  });
});

describe('/api/events/:eventId/answers', () => {
  const at = (eventId: string) =>
    exportAnswers(new Request(`https://jeiger.test/api/events/${eventId}/answers`), {
      params: Promise.resolve({ eventId }),
    });

  it('relays the export with the session and names the file itself', async () => {
    rawApiFetch.mockResolvedValue(
      new Response('Name,Your phone\r\nAda,+44\r\n', {
        status: 200,
        headers: { 'Content-Disposition': 'attachment; filename="../../evil.csv"' },
      }),
    );
    const response = await at(EVENT);
    expect(response.status).toBe(200);
    expect(rawApiFetch.mock.calls[0]?.[0]).toMatchObject({
      path: `/events/${EVENT}/attendees/answers/export`,
      accessToken: 'token',
    });
    expect(response.headers.get('Content-Disposition')).toBe(
      `attachment; filename="event-${EVENT}-answers.csv"`,
    );
    expect(response.headers.get('Cache-Control')).toBe('no-store, private');
    expect(await response.text()).toContain('Ada');
  });

  it('words the export policy’s 403, and asks nothing for an id that is not one', async () => {
    rawApiFetch.mockResolvedValue(new Response('', { status: 403 }));
    const refused = await at(EVENT);
    expect(refused.status).toBe(403);
    expect(await refused.text()).toContain('may not download');

    rawApiFetch.mockReset();
    expect((await at('not-an-id')).status).toBe(404);
    expect(rawApiFetch).not.toHaveBeenCalled();
  });
});
