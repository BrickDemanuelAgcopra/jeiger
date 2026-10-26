/**
 * Organizer broadcasts in this app (P88d · TASK-088d over P88a's API).
 *
 * - **The routes are a contract.** The notification's seeded deep link, the
 *   contracts' `broadcastPath` and this app's route file are one string, so a
 *   moved page fails here rather than in somebody's inbox (PRD §12 q541).
 * - **The custom picker offers the population the API accepts**: attendees
 *   and the live queue, an RSVP winning over a queue entry.
 * - **The send keeps what a person can act on**: the fixed subject type, the
 *   key, a custom segment's people only when it is custom, the 429's wait, the
 *   422's per-field errors from `details.fieldErrors`, and a redirect to the
 *   new campaign on success.
 * - **The throttle copy renders** for every shape of wait, including none of
 *   one unit.
 * - **The CSV relay** passes the file through with a name built from checked
 *   parts and turns a refusal into a sentence.
 */

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { createTranslator, type AbstractIntlMessages } from 'next-intl';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BROADCAST_DEEP_LINK_TEMPLATE,
  broadcastWaitUnits,
  broadcastPath,
  type AttendanceRow,
  type OrganizerWaitlistEntry,
} from '@jeiger/contracts';

const apiFetch = vi.fn();
const rawApiFetch = vi.fn();
const assertCsrf = vi.fn();
const revalidatePath = vi.fn();
let token: string | undefined = 'token';

const redirect = vi.fn((to: string) => {
  throw new Error(`NEXT_REDIRECT ${to}`);
});
vi.mock('next/navigation', () => ({ redirect: (to: string) => redirect(to) }));
vi.mock('next/cache', () => ({ revalidatePath: (path: string) => revalidatePath(path) }));
vi.mock('@/lib/server/session', () => ({ accessToken: async () => token }));
vi.mock('@/lib/server/bff', () => ({
  forwardedFromHeaders: async () => ({}),
  forwardedFrom: () => ({}),
  unguarded: async (handler: () => Promise<unknown>) => handler(),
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
  return {
    ApiError: actual.ApiError,
    apiFetch: (...args: unknown[]) => apiFetch(...args),
    rawApiFetch: (...args: unknown[]) => rawApiFetch(...args),
  };
});

const { ApiError } = await import('@/lib/server/api-client');
const { sendEventBroadcast } = await import('@/actions/broadcast.actions');
const { GET: exportAudience } = await import('@/app/api/broadcasts/export/route');
const {
  broadcastExportHref,
  eventBroadcastsHref,
  eventPickablePeople,
  receivedBroadcastHref,
  ruleAudiencesOf,
} = await import('@/lib/broadcast-view');

const EVENT = '33333333-3333-4333-8333-333333333333';
const SENT = '44444444-4444-4444-8444-444444444444';
const ANA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const BEN = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const CAL = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const KEY = 'b4f6a1c2-0d3e-4f5a-9b8c-7d6e5f4a3b2c';

/** A route file for a path, the way the App Router resolves it. */
function routeFile(...segments: string[]): string {
  return resolve(process.cwd(), 'src', 'app', ...segments);
}

beforeEach(() => {
  apiFetch.mockReset();
  rawApiFetch.mockReset();
  assertCsrf.mockReset();
  redirect.mockClear();
  revalidatePath.mockClear();
  token = 'token';
});

describe('the routes are one contract with the copy and the phone', () => {
  it('opens the seeded deep link at a page that exists', () => {
    expect(receivedBroadcastHref(SENT)).toBe(broadcastPath(SENT));
    expect(BROADCAST_DEEP_LINK_TEMPLATE.replace('{{broadcastId}}', SENT)).toBe(
      receivedBroadcastHref(SENT),
    );
    expect(existsSync(routeFile('(consumer)', 'broadcasts', '[broadcastId]', 'page.tsx'))).toBe(
      true,
    );
  });

  it('puts the composer beside the event’s other organizer consoles', () => {
    expect(eventBroadcastsHref(EVENT)).toBe(`/events/${EVENT}/broadcasts`);
    expect(
      existsSync(routeFile('(consumer)', 'events', '[eventId]', 'broadcasts', 'page.tsx')),
    ).toBe(true);
  });

  it('links each download at the relay, which exists', () => {
    expect(broadcastExportHref('event', EVENT, 'going')).toBe(
      `/api/broadcasts/export?subjectType=event&subjectId=${EVENT}&audience=going`,
    );
    expect(existsSync(routeFile('api', 'broadcasts', 'export', 'route.ts'))).toBe(true);
  });

  it('offers an event every audience but custom as a counted choice', () => {
    // TASK-174: Can't Go and Invited are a Meetup's; the page offers them only there.
    expect(ruleAudiencesOf('event')).toEqual([
      'attendees',
      'going',
      'maybe',
      'waitlist',
      'declined',
      'invited',
    ]);
    expect(ruleAudiencesOf('group')).toEqual(['members']);
  });
});

describe('the custom picker', () => {
  const row = (userId: string, rsvpStatus: string): AttendanceRow => ({
    userId,
    displayName: userId.slice(0, 3),
    rsvpStatus,
    guests: 0,
    attendance: null,
    attendanceAt: null,
    method: null,
  });
  const entry = (userId: string, status: string) =>
    ({ userId, displayName: 'q', status }) as unknown as OrganizerWaitlistEntry;

  it('offers attendees and the live queue, once each, an RSVP winning', () => {
    const people = eventPickablePeople(
      [row(ANA, 'going'), row(BEN, 'maybe'), row(CAL, 'not_going'), row(ANA, 'going')],
      [entry(BEN, 'waiting'), entry(CAL, 'offered'), entry(KEY, 'left')],
    );
    expect(people.map((person) => [person.userId, person.list])).toEqual([
      [ANA, 'going'],
      [BEN, 'maybe'],
      [CAL, 'waitlist'],
    ]);
  });
});

function composed(fields: Record<string, string | readonly string[]>): FormData {
  const form = new FormData();
  form.set('csrf', 'c');
  form.set('idempotencyKey', KEY);
  form.set('subjectId', EVENT);
  form.set('title', 'Doors at seven');
  form.set('body', 'Bring your ticket.');
  for (const [name, value] of Object.entries(fields)) {
    if (typeof value === 'string') form.set(name, value);
    else for (const one of value) form.append(name, one);
  }
  return form;
}

const view = {
  id: SENT,
  subjectType: 'event',
  subjectId: EVENT,
  senderUserId: ANA,
  audience: 'going',
  title: 'Doors at seven',
  body: 'Bring your ticket.',
  status: 'queued',
  createdAt: '2026-09-25T10:00:00.000Z',
  completedAt: null,
  tracking: { targeted: 2, notified: 0, inboxDelivered: 0, inboxRead: 0, opened: 0 },
};

describe('sendEventBroadcast', () => {
  it('sends a rule audience about this event, with the key, and no people', async () => {
    apiFetch.mockResolvedValueOnce(view);
    await expect(
      sendEventBroadcast(undefined, composed({ audience: 'going', userIds: [ANA] })),
    ).rejects.toThrow(`NEXT_REDIRECT /events/${EVENT}/broadcasts?sent=${SENT}`);
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: '/broadcasts',
        idempotencyKey: KEY,
        body: {
          subjectType: 'event',
          subjectId: EVENT,
          audience: { kind: 'going' },
          title: 'Doors at seven',
          body: 'Bring your ticket.',
        },
      }),
    );
    // Both, because the destination differs only by its query (P85e).
    expect(revalidatePath).toHaveBeenCalledWith(`/events/${EVENT}/broadcasts`);
  });

  it('carries the people ticked for a custom segment', async () => {
    apiFetch.mockResolvedValueOnce({ ...view, audience: 'custom' });
    await expect(
      sendEventBroadcast(undefined, composed({ audience: 'custom', userIds: [ANA, BEN] })),
    ).rejects.toThrow('NEXT_REDIRECT');
    expect(apiFetch.mock.calls[0]?.[0]).toMatchObject({
      body: { audience: { kind: 'custom', userIds: [ANA, BEN] } },
    });
  });

  it('refuses a custom segment of nobody without asking the API', async () => {
    const result = await sendEventBroadcast(undefined, composed({ audience: 'custom' }));
    expect(result).toMatchObject({ ok: false });
    expect(result.ok ? [] : result.fieldErrors.map((error) => error.path)).toContain(
      'audience.userIds',
    );
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('sends nothing without a key, a session or a valid CSRF token', async () => {
    const noKey = composed({ audience: 'going' });
    noKey.delete('idempotencyKey');
    expect((await sendEventBroadcast(undefined, noKey)).ok).toBe(false);

    token = undefined;
    expect(await sendEventBroadcast(undefined, composed({ audience: 'going' }))).toMatchObject({
      code: 'unauthenticated',
    });

    token = 'token';
    const { CsrfError } = await import('@/lib/server/csrf');
    assertCsrf.mockImplementationOnce(() => {
      throw new CsrfError('Reload the page and try again.');
    });
    expect(await sendEventBroadcast(undefined, composed({ audience: 'going' }))).toMatchObject({
      code: 'forbidden',
    });
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('keeps the 429’s wait and which limit it was', async () => {
    apiFetch.mockRejectedValueOnce(
      new ApiError(429, {
        code: 'rate_limited',
        message: 'This audience has already had 3 broadcasts in 24 hours.',
        fieldErrors: [],
        details: {
          reason: 'throttled',
          scope: 'subject',
          resetsAt: '2026-09-26T08:00:00.000Z',
          max: 3,
          windowHours: 24,
        },
      }),
    );
    expect(await sendEventBroadcast(undefined, composed({ audience: 'going' }))).toEqual({
      ok: false,
      message: 'This audience has already had 3 broadcasts in 24 hours.',
      fieldErrors: [],
      code: 'throttled',
      details: {
        scope: 'subject',
        resetsAt: '2026-09-26T08:00:00.000Z',
        max: '3',
        windowHours: '24',
      },
    });
  });

  it('binds the 422’s details.fieldErrors to their controls', async () => {
    apiFetch.mockRejectedValueOnce(
      new ApiError(422, {
        code: 'validation_failed',
        message: 'The broadcast could not be sent as written.',
        fieldErrors: [],
        details: {
          reason: 'invalid',
          fieldErrors: [
            { field: 'title', code: 'too_long', message: 'A title is at most 120 characters.' },
          ],
        },
      }),
    );
    const result = await sendEventBroadcast(undefined, composed({ audience: 'going' }));
    expect(result).toMatchObject({
      ok: false,
      code: 'invalid',
      fieldErrors: [
        { path: 'title', code: 'too_long', message: 'A title is at most 120 characters.' },
      ],
    });
  });
});

describe('the composer copy', () => {
  const messages = JSON.parse(
    readFileSync(resolve(process.cwd(), 'messages', 'en.json'), 'utf8'),
  ) as AbstractIntlMessages;
  // Untyped on purpose: the catalogue is read from disk, so the key is checked by
  // the assertion rather than by next-intl's key inference.
  const translate = createTranslator({ locale: 'en', messages }) as unknown as (
    key: string,
    values: Readonly<Record<string, number | string>>,
  ) => string;
  const t = (key: string, values: Readonly<Record<string, number | string>>): string =>
    translate(`broadcasts.composer.${key}`, values);

  const say = (key: string, waitHours: number, waitMinutes: number): string =>
    t(key, {
      max: 3,
      hours: 24,
      wait: t(`wait.${broadcastWaitUnits({ hours: waitHours, minutes: waitMinutes })}`, {
        hours: waitHours,
        minutes: waitMinutes,
      }),
    });

  it.each([
    [0, 1, 'in 1 minute.'],
    [0, 45, 'in 45 minutes.'],
    [1, 0, 'in 1 hour.'],
    [24, 0, 'in 24 hours.'],
    [3, 20, 'in 3 hours 20 minutes.'],
    [0, 0, 'in a moment.'],
  ])('words a wait of %ih %im with no zero unit', (waitHours, waitMinutes, ending) => {
    const said = say('throttledSubject', waitHours, waitMinutes);
    expect(said.endsWith(ending), said).toBe(true);
    expect(said).not.toMatch(/0 (hours|minutes)/u);
    expect(say('throttledSender', waitHours, waitMinutes)).toContain('You have already sent 3');
  });
});

describe('the CSV relay', () => {
  const at = (query: string) => new Request(`https://jeiger.test/api/broadcasts/export?${query}`);

  it('passes the file through under a name built from the checked query', async () => {
    rawApiFetch.mockResolvedValueOnce(new Response('"user_id"\r\n', { status: 200 }));
    const response = await exportAudience(
      at(`subjectType=event&subjectId=${EVENT}&audience=going`),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    expect(response.headers.get('content-disposition')).toBe(
      `attachment; filename="event-${EVENT}-going.csv"`,
    );
    expect(response.headers.get('cache-control')).toBe('no-store, private');
    expect(await response.text()).toBe('"user_id"\r\n');
    expect(rawApiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        path: `/broadcasts/audience/export?subjectType=event&subjectId=${EVENT}&audience=going`,
        accessToken: 'token',
      }),
    );
  });

  it('refuses an audience the subject has, or custom, before asking the API', async () => {
    for (const query of [
      `subjectType=group&subjectId=${EVENT}&audience=going`,
      `subjectType=event&subjectId=${EVENT}&audience=custom`,
      `subjectType=event&subjectId=not-an-id&audience=going`,
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- three independent refusals, in order
      expect((await exportAudience(at(query))).status).toBe(404);
    }
    expect(rawApiFetch).not.toHaveBeenCalled();
  });

  it('says why in a sentence when the API refuses', async () => {
    rawApiFetch.mockResolvedValueOnce(new Response('{}', { status: 403 }));
    const refused = await exportAudience(at(`subjectType=event&subjectId=${EVENT}&audience=going`));
    expect(refused.status).toBe(403);
    expect(refused.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(await refused.text()).toContain('switched off here');

    token = undefined;
    const signedOut = await exportAudience(
      at(`subjectType=event&subjectId=${EVENT}&audience=going`),
    );
    expect(signedOut.status).toBe(401);
  });
});
