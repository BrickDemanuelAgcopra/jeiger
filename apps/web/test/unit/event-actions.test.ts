/**
 * P52's Server Actions at their seams: what reaches the API and what comes back
 * to the form (`actions/event.actions.ts`).
 *
 * - `setCostShare` sends only what the scheme takes — percentages under CUSTOM,
 *   no override under the RPS Challenge — and turns PDD §8.3's structured 400
 *   into field errors keyed by the row they name.
 * - `sendInvitations` sends a draft through `publish-and-send` — one call that
 *   publishes only if the invitations go out (TASK-170 · `EVT-12`) — and a
 *   published event through `send`, both with the form's `Idempotency-Key`.
 * - Every action refuses without the CSRF check passing.
 * - `addParticipant` reads a phone the way people type one and words each
 *   refused box itself, sending nothing (TASK-130).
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
// TASK-133: the host's pick is kept for the next row (`phone-countries.test.ts`).
const rememberPhoneCountry = vi.fn(async (_picked: string | undefined) => undefined);
vi.mock('@/lib/server/phone-countries', () => ({
  rememberPhoneCountry: (picked: string | undefined) => rememberPhoneCountry(picked),
}));
// P75: every action forwards the edge headers (`edge-forwarding.test.ts`).
vi.mock('@/lib/server/bff', () => ({
  forwardedFromHeaders: async () => ({ geo: { 'cf-ipcountry': 'CA', 'cf-ipcity': 'Toronto' } }),
}));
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
const { addParticipant, sendInvitations, setCostShare } = await import('@/actions/event.actions');

const EVENT = '5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11';
const SAM = '9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f';

function form(entries: Record<string, string>): FormData {
  const data = new FormData();
  data.set('csrf', 'ok');
  data.set('eventId', EVENT);
  for (const [key, value] of Object.entries(entries)) data.set(key, value);
  return data;
}

const organizerEvent = (status: string) => ({
  id: EVENT,
  type: 'date',
  status,
  groupId: null,
  organizerUserId: SAM,
  title: 'Dinner',
  description: null,
  startsAt: '2026-10-01T18:00:00.000Z',
  durationMin: 120,
  timezone: 'Europe/London',
  format: 'in_person',
  isPaid: false,
  venueBusinessId: null,
  locationId: null,
  address: null,
  directions: null,
  categoryId: null,
  coverMediaId: null,
  currency: 'GBP',
  createdFromProductId: null,
  themeProductIds: [],
  topicIds: [],
  hosts: [],
  publishedAt: null,
  cancelledAt: null,
  cancelReason: null,
  online: null,
  seriesId: null,
  occurrenceStartsAt: null,
  createdAt: '2026-09-15T10:00:00.000Z',
  updatedAt: '2026-09-15T10:00:00.000Z',
  onlineUrl: null,
  onlinePassword: null,
  onlineInstructions: null,
  onlineLinkHidden: true,
  hasManagedMeeting: false,
  seriesDetached: false,
  state: 'Draft',
});

beforeEach(() => {
  apiFetch.mockReset();
  assertCsrf.mockReset();
});

describe('setCostShare', () => {
  it('sends the planned headcount, and null for an emptied box (TASK-143)', async () => {
    apiFetch.mockResolvedValue({});
    await setCostShare(
      undefined,
      form({ eventType: 'meetup', scheme: 'EQUAL', plannedHeadcount: '6' }),
    );
    expect(apiFetch.mock.calls[0]?.[0]).toMatchObject({
      method: 'PUT',
      body: { scheme: 'EQUAL', plannedHeadcount: 6 },
    });

    apiFetch.mockClear();
    await setCostShare(
      undefined,
      form({ eventType: 'meetup', scheme: 'EQUAL', plannedHeadcount: '' }),
    );
    expect(apiFetch.mock.calls[0]?.[0]).toMatchObject({ body: { plannedHeadcount: null } });

    apiFetch.mockClear();
    await setCostShare(undefined, form({ eventType: 'meetup', scheme: 'CUSTOM' }));
    expect(apiFetch.mock.calls[0]?.[0]).not.toHaveProperty('body.plannedHeadcount');
  });

  it('refuses a headcount below two beside the box, sending nothing (TASK-143)', async () => {
    const result = await setCostShare(
      undefined,
      form({ eventType: 'meetup', scheme: 'EQUAL', plannedHeadcount: '1' }),
    );
    expect(result).toMatchObject({
      ok: false,
      fieldErrors: [{ path: 'plannedHeadcount', code: 'invalid' }],
    });
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('sends percentages under CUSTOM, with the other costs in minor units and the old override cleared (TASK-230)', async () => {
    apiFetch.mockResolvedValue({});
    const result = await setCostShare(
      undefined,
      form({
        eventType: 'meetup',
        scheme: 'CUSTOM',
        'pct:organizer': '40',
        [`pct:${SAM}`]: '60',
        otherCost: '45.50',
        currencyDigits: '2',
      }),
    );
    expect(result).toEqual({ ok: true, data: null });
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'PUT',
        path: `/events/${EVENT}/cost-share`,
        body: {
          eventType: 'meetup',
          scheme: 'CUSTOM',
          shares: [
            { party: 'organizer', pct: 40 },
            { party: SAM, pct: 60 },
          ],
          otherCostMinor: 4550,
          estimatedCostOverrideMinor: null,
        },
      }),
    );
  });

  it('sends neither shares nor an override under the RPS Challenge (CS-2)', async () => {
    apiFetch.mockResolvedValue({});
    await setCostShare(
      undefined,
      form({
        eventType: 'date',
        scheme: 'RPS_CHALLENGE',
        otherCost: '99',
        'pct:organizer': '100',
      }),
    );
    expect(apiFetch.mock.calls[0]?.[0]).toMatchObject({
      body: { eventType: 'date', scheme: 'RPS_CHALLENGE' },
    });
    expect(Object.keys((apiFetch.mock.calls[0]?.[0] as { body: object }).body)).toEqual([
      'eventType',
      'scheme',
    ]);
  });

  it('turns the structured 400 into errors keyed by the row, and the total under the table', async () => {
    apiFetch.mockRejectedValue(
      new ApiError(400, {
        code: 'validation_failed',
        message: 'A share must be one of 10, 20%.',
        fieldErrors: [],
        details: {
          reason: 'invalid',
          errors: [
            {
              field: 'shares[1].pct',
              code: 'not_in_steps',
              message: 'A share must be one of 10, 20%.',
              party: SAM,
            },
            { field: 'shares', code: 'sum_not_100', message: 'The shares add up to 95%.' },
          ],
        },
      }),
    );
    const result = await setCostShare(
      undefined,
      form({ eventType: 'meetup', scheme: 'CUSTOM', 'pct:organizer': '60', [`pct:${SAM}`]: '35' }),
    );
    expect(result).toMatchObject({
      ok: false,
      code: 'cost_share_invalid',
      fieldErrors: [
        { path: `shares.${SAM}`, code: 'not_in_steps' },
        { path: 'shares', code: 'sum_not_100' },
      ],
    });
  });

  it('names a can() denial', async () => {
    apiFetch.mockRejectedValue(
      new ApiError(403, {
        code: 'forbidden',
        message: 'Not on your plan.',
        fieldErrors: [],
        details: { reason: 'plan' },
      }),
    );
    const result = await setCostShare(
      undefined,
      form({ eventType: 'date', scheme: 'RPS_CHALLENGE' }),
    );
    expect(result).toMatchObject({ ok: false, code: 'denied:plan' });
  });

  it('refuses without the CSRF check', async () => {
    const { CsrfError } = await import('@/lib/server/csrf');
    assertCsrf.mockRejectedValue(new CsrfError('Bad token'));
    const result = await setCostShare(undefined, form({ eventType: 'meetup', scheme: 'EQUAL' }));
    expect(result).toMatchObject({ ok: false, code: 'forbidden' });
    expect(apiFetch).not.toHaveBeenCalled();
  });
});

describe('sendInvitations', () => {
  it('carries a spent quota’s resetsAt when the publish half is refused (TASK-130b)', async () => {
    apiFetch.mockResolvedValueOnce(organizerEvent('draft')).mockRejectedValueOnce(
      new ApiError(403, {
        code: 'forbidden',
        message: 'You do not have access to this capability.',
        fieldErrors: [],
        details: { reason: 'quota', resetsAt: '2026-11-01T00:00:00.000Z' },
      }),
    );
    const result = await sendInvitations(
      undefined,
      form({ eventType: 'meetup', idempotencyKey: `event-send:${EVENT}:abc12345` }),
    );
    expect(result).toMatchObject({
      ok: false,
      code: 'denied:quota',
      details: { resetsAt: '2026-11-01T00:00:00.000Z' },
    });
    // One read, one send: there is no second request a refusal could leave half done.
    expect(apiFetch).toHaveBeenCalledTimes(2);
  });

  it('sends a draft in one call that publishes it only if the send goes out (EVT-12)', async () => {
    apiFetch.mockResolvedValueOnce(organizerEvent('draft')).mockResolvedValueOnce({});
    await expect(
      sendInvitations(
        undefined,
        form({ eventType: 'date', idempotencyKey: `event-send:${EVENT}:abc12345` }),
      ),
    ).rejects.toThrow(`NEXT_REDIRECT /events/${EVENT}`);
    expect(
      apiFetch.mock.calls.map(([request]) => [
        (request as { method?: string }).method ?? 'GET',
        (request as { path: string }).path,
      ]),
    ).toEqual([
      ['GET', `/events/${EVENT}`],
      ['POST', `/events/${EVENT}/participants/publish-and-send`],
    ]);
    expect(apiFetch.mock.calls[1]?.[0]).toMatchObject({
      body: { eventType: 'date' },
      idempotencyKey: `event-send:${EVENT}:abc12345`,
    });
  });

  it('keeps a field-error refusal of the send on the form, and never publishes alone', async () => {
    apiFetch.mockResolvedValueOnce(organizerEvent('draft')).mockRejectedValueOnce(
      new ApiError(400, {
        code: 'validation_failed',
        message: 'The terms no longer add up.',
        fieldErrors: [],
        details: {
          errors: [
            {
              field: 'scheme',
              code: 'scheme_unavailable',
              message: 'Choose how the cost is shared.',
            },
          ],
        },
      }),
    );
    const result = await sendInvitations(
      undefined,
      form({ eventType: 'meetup', idempotencyKey: `event-send:${EVENT}:abc12345` }),
    );
    expect(result).toMatchObject({ ok: false, code: 'cost_share_invalid' });
    expect(apiFetch.mock.calls.map(([request]) => (request as { path: string }).path)).toEqual([
      `/events/${EVENT}`,
      `/events/${EVENT}/participants/publish-and-send`,
    ]);
  });

  it('sends an event that is already published without publishing it again', async () => {
    apiFetch.mockResolvedValueOnce(organizerEvent('published')).mockResolvedValueOnce({});
    await expect(
      sendInvitations(
        undefined,
        form({ eventType: 'meetup', idempotencyKey: 'event-send:retry-1' }),
      ),
    ).rejects.toThrow('NEXT_REDIRECT');
    expect(apiFetch).toHaveBeenCalledTimes(2);
    expect((apiFetch.mock.calls[1]?.[0] as { path: string }).path).toBe(
      `/events/${EVENT}/participants/send`,
    );
  });

  it('refuses a malformed key before calling anything', async () => {
    const result = await sendInvitations(
      undefined,
      form({ eventType: 'date', idempotencyKey: 'no spaces allowed' }),
    );
    expect(result.ok).toBe(false);
    expect(apiFetch).not.toHaveBeenCalled();
  });
});

describe('addParticipant (TASK-130)', () => {
  it('drops spaces, dashes, dots and brackets from the phone before sending it', async () => {
    apiFetch.mockResolvedValue({});
    const result = await addParticipant(
      undefined,
      form({ name: 'Sam', email: 'sam@example.test', phone: '+1 (415) 555-01.23' }),
    );
    expect(result.ok).toBe(true);
    expect(apiFetch.mock.calls[0]?.[0]).toMatchObject({
      method: 'POST',
      path: `/events/${EVENT}/participants`,
      body: { name: 'Sam', email: 'sam@example.test', phone: '+14155550123' },
    });
  });

  it('refuses a phone with no country code beside the phone box, and sends nothing', async () => {
    const result = await addParticipant(
      undefined,
      form({ name: 'Sam', email: 'sam@example.test', phone: '07700 900123' }),
    );
    expect(result).toMatchObject({
      ok: false,
      code: 'validation_failed',
      fieldErrors: [
        {
          path: 'phone',
          message:
            'Check the number for the country chosen, or start it with + and the country code.',
        },
      ],
    });
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('reads a number dialled at home for the country chosen beside it (TASK-133)', async () => {
    apiFetch.mockResolvedValue({});
    const result = await addParticipant(
      undefined,
      form({ name: 'Ana', phone: '0917 123 4567', phoneCountry: 'PH' }),
    );
    expect(result.ok).toBe(true);
    expect(apiFetch.mock.calls[0]?.[0]).toMatchObject({
      body: { name: 'Ana', phone: '+639171234567' },
    });
    expect(rememberPhoneCountry).toHaveBeenLastCalledWith('PH');
  });

  it('refuses a number that is not valid for the country chosen, sending nothing (TASK-133)', async () => {
    const result = await addParticipant(
      undefined,
      form({ name: 'Ana', phone: '0917 12', phoneCountry: 'PH' }),
    );
    expect(result).toMatchObject({ ok: false, fieldErrors: [{ path: 'phone' }] });
    expect(apiFetch).not.toHaveBeenCalled();
    // A refused row still keeps the host's pick: they chose it either way.
    expect(rememberPhoneCountry).toHaveBeenLastCalledWith('PH');
  });

  it('reads a number typed with + as written, whatever country is chosen (TASK-133)', async () => {
    apiFetch.mockResolvedValue({});
    await addParticipant(
      undefined,
      form({ name: 'Jo', phone: '+44 7700 900123', phoneCountry: 'PH' }),
    );
    expect(apiFetch.mock.calls[0]?.[0]).toMatchObject({ body: { phone: '+447700900123' } });
  });

  it('never guesses a country that was not chosen, nor one the library does not know (TASK-133)', async () => {
    for (const phoneCountry of ['', 'ZZ']) {
      const result = await addParticipant(
        undefined,
        form({ name: 'Ana', phone: '0917 123 4567', phoneCountry }),
      );
      expect(result).toMatchObject({ ok: false, fieldErrors: [{ path: 'phone' }] });
    }
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('says beside both boxes that an email or a phone is needed', async () => {
    const result = await addParticipant(undefined, form({ name: 'Sam' }));
    expect(result.ok).toBe(false);
    expect(result.ok ? [] : result.fieldErrors.map(({ path, message }) => [path, message])).toEqual(
      [
        ['email', 'Add an email address or a phone number.'],
        ['phone', 'Add an email address or a phone number.'],
      ],
    );
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('names an empty name and a malformed email on their own boxes', async () => {
    const result = await addParticipant(undefined, form({ name: ' ', email: 'not-an-address' }));
    expect(result.ok ? [] : result.fieldErrors.map(({ path }) => path).toSorted()).toEqual([
      'email',
      'name',
    ]);
    expect(apiFetch).not.toHaveBeenCalled();
  });
});

describe('addParticipant from the invitee picker (TASK-170 · EVT-11)', () => {
  it('invites a JEIGER account by its id and display name, with no address', async () => {
    apiFetch.mockResolvedValue({});
    const result = await addParticipant(undefined, form({ userId: SAM, name: 'Sam Rivera' }));
    expect(result.ok).toBe(true);
    expect(apiFetch.mock.calls[0]?.[0]).toMatchObject({
      method: 'POST',
      path: `/events/${EVENT}/participants`,
      body: { userId: SAM, name: 'Sam Rivera' },
    });
    // No address travels: the body is serialised, and an absent box is `undefined`.
    expect(
      (apiFetch.mock.calls[0]?.[0] as { body: { email?: unknown } }).body.email,
    ).toBeUndefined();
  });

  it('refuses an id that is not one, sending nothing', async () => {
    const result = await addParticipant(undefined, form({ userId: 'not-an-id', name: 'Sam' }));
    expect(result.ok).toBe(false);
    expect(apiFetch).not.toHaveBeenCalled();
  });
});
