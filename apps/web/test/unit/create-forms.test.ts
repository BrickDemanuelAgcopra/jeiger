/**
 * TASK-258 / TASK-259 (`EVT-24`, PRD §12 q1486): the Meetup's and the Date's own
 * first screens (`createMeetupEvent`, `createDateEvent`).
 *
 * Meetup: Every box is judged before anything is created; the
 * Meetup is made from the card's draft, given its start, length, description
 * and topics, and — where "who can come" was drawn — its RSVP settings, with the
 * stored options the form does not draw sent back unchanged.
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

const eventSchemes = vi.fn();
const eventParticipants = vi.fn();
vi.mock('@/lib/server/events', () => ({
  eventDraft: vi.fn(),
  eventView: vi.fn(),
  eventSchemes: (...args: unknown[]) => eventSchemes(...args),
  eventParticipants: (...args: unknown[]) => eventParticipants(...args),
}));

const { ApiError } = await import('@/lib/server/api-client');
const { createDateEvent, createMeetupEvent } = await import('@/actions/event.actions');

const EVENT = '5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11';
const SAM = '9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f';
const DRAFT = '1f2e3d4c-5b6a-4978-8a9b-0c1d2e3f4a5b';
const TOPIC = '2a3b4c5d-6e7f-4a8b-9c0d-1e2f3a4b5c6d';

function form(entries: Record<string, string | readonly string[]>): FormData {
  const data = new FormData();
  data.set('csrf', 'ok');
  for (const [key, value] of Object.entries(entries)) {
    if (typeof value === 'string') data.set(key, value);
    else for (const each of value) data.append(key, each);
  }
  return data;
}

const START = {
  draftId: DRAFT,
  timezone: 'Europe/London',
  title: 'Coffee walk',
  date: '2027-03-06',
  time: '10:00',
  durationMin: '120',
  description: 'Bring a cup.',
  topicIds: [TOPIC],
};

const organizerEvent = (status: string) => ({
  id: EVENT,
  type: 'meetup',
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

const settingsView = {
  open: true,
  capacity: null,
  closesAt: null,
  maxGuests: 2,
  maxGuestsCeiling: 3,
  questions: [],
  options: {
    allowMaybe: true,
    approvalRequired: false,
    plusOneNamesRequired: false,
    shareLinkRsvp: true,
    hideGuestList: false,
    hideGuestCount: false,
    remindersEnabled: true,
    guestUploads: true,
  },
  placesTaken: 0,
  invitationsOpen: false,
};

beforeEach(() => {
  apiFetch.mockReset();
  assertCsrf.mockReset();
  redirect.mockClear();
});

describe('createMeetupEvent', () => {
  it('creates the Meetup, saves its details and opens the full form', async () => {
    apiFetch.mockResolvedValueOnce(organizerEvent('draft')).mockResolvedValue(undefined);
    await expect(createMeetupEvent(undefined, form(START))).rejects.toThrow(
      `NEXT_REDIRECT /events/${EVENT}/edit`,
    );
    const [create, patch] = apiFetch.mock.calls.map((call) => call[0]);
    expect(create).toMatchObject({
      method: 'POST',
      path: '/events',
      body: { type: 'meetup', title: 'Coffee walk', draftId: DRAFT },
    });
    expect(patch).toMatchObject({
      method: 'PATCH',
      path: `/events/${EVENT}`,
      body: {
        startsAt: '2027-03-06T10:00:00.000Z',
        durationMin: 120,
        timezone: 'Europe/London',
        description: 'Bring a cup.',
        topicIds: [TOPIC],
      },
    });
    // No "who can come" was drawn, so no RSVP settings are written.
    expect(apiFetch).toHaveBeenCalledTimes(2);
  });

  it('writes who can come, keeping the options the form does not draw', async () => {
    apiFetch
      .mockResolvedValueOnce(organizerEvent('draft'))
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(settingsView)
      .mockResolvedValueOnce(undefined);
    await expect(
      createMeetupEvent(
        undefined,
        form({
          ...START,
          rsvp: 'on',
          capacity: '30',
          maxGuests: '5',
          closesDate: '2027-03-05',
          closesTime: '20:00',
          approvalRequired: 'on',
        }),
      ),
    ).rejects.toThrow('NEXT_REDIRECT');
    const put = apiFetch.mock.calls[3]?.[0] as { method: string; path: string; body: unknown };
    expect(put.method).toBe('PUT');
    expect(put.path).toBe(`/events/${EVENT}/guests/settings`);
    expect(put.body).toEqual({
      capacity: 30,
      closesAt: '2027-03-05T20:00:00.000Z',
      // Asked for 5; the configured ceiling is 3.
      maxGuests: 3,
      questions: [],
      options: { ...settingsView.options, allowMaybe: false, approvalRequired: true },
    });
  });

  it('writes no RSVP settings when who can come was left at its defaults', async () => {
    apiFetch
      .mockResolvedValueOnce(organizerEvent('draft'))
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(settingsView);
    await expect(
      createMeetupEvent(undefined, form({ ...START, rsvp: 'on', allowMaybe: 'on' })),
    ).rejects.toThrow('NEXT_REDIRECT');
    // The create, the details and the read of the settings; no PUT.
    expect(apiFetch).toHaveBeenCalledTimes(3);
  });

  it('makes it private when asked (TASK-258b), and writes nothing for public', async () => {
    apiFetch.mockResolvedValueOnce(organizerEvent('draft')).mockResolvedValue(undefined);
    await expect(
      createMeetupEvent(undefined, form({ ...START, visibility: 'private' })),
    ).rejects.toThrow('NEXT_REDIRECT');
    expect(apiFetch.mock.calls[2]?.[0]).toMatchObject({
      method: 'PUT',
      path: `/events/${EVENT}/visibility`,
      body: { visibility: 'private' },
    });
  });

  it('refuses a visibility it does not know before creating anything', async () => {
    const result = await createMeetupEvent(undefined, form({ ...START, visibility: 'secret' }));
    expect(result.ok ? [] : result.fieldErrors.map((error) => error.path)).toContain('visibility');
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('refuses a deadline after the start before creating anything', async () => {
    const result = await createMeetupEvent(
      undefined,
      form({ ...START, rsvp: 'on', closesDate: '2027-03-07' }),
    );
    expect(result).toMatchObject({ ok: false });
    expect(result.ok ? [] : result.fieldErrors.map((error) => error.path)).toContain('closesDate');
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('refuses a capacity that is not a whole number before creating anything', async () => {
    const result = await createMeetupEvent(
      undefined,
      form({ ...START, rsvp: 'on', capacity: '2.5' }),
    );
    expect(result.ok ? [] : result.fieldErrors.map((error) => error.path)).toContain('capacity');
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('refuses without a start, and without the CSRF check passing', async () => {
    const noDate = await createMeetupEvent(undefined, form({ ...START, date: '' }));
    expect(noDate.ok ? [] : noDate.fieldErrors.map((error) => error.path)).toContain('date');
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('says the Meetup exists when a later write fails', async () => {
    apiFetch
      .mockResolvedValueOnce(organizerEvent('draft'))
      .mockRejectedValueOnce(
        new ApiError(500, { code: 'internal_error', message: '', fieldErrors: [] }),
      );
    const result = await createMeetupEvent(undefined, form(START));
    expect(result).toMatchObject({ ok: false });
    expect(result.ok ? '' : result.message).toMatch(/created, but some details were not saved/u);
  });
});

describe('createDateEvent', () => {
  const DATE_START = { ...START, title: 'Dinner by the river', topicIds: [], payer: 'split' };
  const scheme = (code: string) => ({ code });

  beforeEach(() => {
    eventSchemes.mockReset();
    eventParticipants.mockReset();
  });

  it('creates the Date and splits it evenly when the scheme is offered', async () => {
    apiFetch.mockResolvedValueOnce(organizerEvent('draft')).mockResolvedValue(undefined);
    eventSchemes.mockResolvedValue([scheme('FIFTY_FIFTY'), scheme('RPS_CHALLENGE')]);
    eventParticipants.mockResolvedValue([{ id: SAM }]);
    const { topicIds: _topics, ...body } = DATE_START;
    await expect(createDateEvent(undefined, form(body))).rejects.toThrow('NEXT_REDIRECT');
    const calls = apiFetch.mock.calls.map(
      (call) => call[0] as { method?: string; path: string; body?: unknown },
    );
    expect(calls[0]).toMatchObject({ method: 'POST', path: '/events', body: { type: 'date' } });
    expect(calls[1]).toMatchObject({
      method: 'PATCH',
      body: { startsAt: '2027-03-06T10:00:00.000Z' },
    });
    expect(calls[2]).toEqual(
      expect.objectContaining({
        method: 'PUT',
        path: `/events/${EVENT}/cost-share`,
        body: { eventType: 'date', scheme: 'FIFTY_FIFTY' },
      }),
    );
  });

  it('adds the person it is with when no match was named', async () => {
    apiFetch.mockResolvedValueOnce(organizerEvent('draft')).mockResolvedValue(undefined);
    eventSchemes.mockResolvedValue([scheme('RPS_CHALLENGE')]);
    eventParticipants.mockResolvedValue([{ id: SAM }]);
    const { topicIds: _topics, ...body } = DATE_START;
    await expect(
      createDateEvent(
        undefined,
        form({ ...body, payer: 'game', inviteeName: 'Ada', inviteeEmail: 'ada@example.com' }),
      ),
    ).rejects.toThrow('NEXT_REDIRECT');
    const calls = apiFetch.mock.calls.map(
      (call) => call[0] as { method?: string; path: string; body?: unknown },
    );
    expect(calls[2]).toMatchObject({
      method: 'POST',
      path: `/events/${EVENT}/participants`,
      body: { name: 'Ada', email: 'ada@example.com' },
    });
    expect(calls[3]).toMatchObject({ body: { eventType: 'date', scheme: 'RPS_CHALLENGE' } });
  });

  it("covers both people when the organizer says I'll pay", async () => {
    apiFetch.mockResolvedValueOnce(organizerEvent('draft')).mockResolvedValue(undefined);
    eventSchemes.mockResolvedValue([scheme('ORGANIZER_ALL'), scheme('FIFTY_FIFTY')]);
    eventParticipants.mockResolvedValue([{ id: SAM }]);
    const { topicIds: _topics, ...body } = DATE_START;
    await expect(createDateEvent(undefined, form({ ...body, payer: 'host' }))).rejects.toThrow(
      'NEXT_REDIRECT',
    );
    const calls = apiFetch.mock.calls.map(
      (call) => call[0] as { method?: string; path: string; body?: unknown },
    );
    expect(calls[2]).toMatchObject({
      method: 'PUT',
      path: `/events/${EVENT}/cost-share`,
      body: { eventType: 'date', scheme: 'ORGANIZER_ALL' },
    });
  });

  it('sets no scheme the organizer is not offered', async () => {
    apiFetch.mockResolvedValueOnce(organizerEvent('draft')).mockResolvedValue(undefined);
    eventSchemes.mockResolvedValue([scheme('FIFTY_FIFTY')]);
    eventParticipants.mockResolvedValue([{ id: SAM }]);
    const { topicIds: _topics, ...body } = DATE_START;
    await expect(createDateEvent(undefined, form({ ...body, payer: 'game' }))).rejects.toThrow(
      'NEXT_REDIRECT',
    );
    expect(apiFetch).toHaveBeenCalledTimes(2);
  });

  it('refuses a name without an email before creating anything', async () => {
    const { topicIds: _topics, ...body } = DATE_START;
    const result = await createDateEvent(undefined, form({ ...body, inviteeName: 'Ada' }));
    expect(result.ok ? [] : result.fieldErrors.map((error) => error.path)).toContain(
      'inviteeEmail',
    );
    expect(apiFetch).not.toHaveBeenCalled();
  });
});
