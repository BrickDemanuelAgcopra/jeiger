/**
 * The group's broadcast composer at its seams (P88d · TASK-088d).
 *
 * - The action asks `permission.group.broadcast` **at the group in the form**
 *   before anything leaves the building, sends `group` as the subject whatever
 *   the browser adds, carries the key, and names people only for a picked
 *   segment.
 * - A 429 keeps its wait and scope; a 422 binds `details.fieldErrors` to
 *   controls; success redirects to the page with the campaign marked.
 * - The CSV relay refuses a group the account does not run with the same 404
 *   as a made-up id, and passes the file through otherwise.
 * - The copy renders the throttle's wait in every shape.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { createTranslator, type AbstractIntlMessages } from 'next-intl';
import { broadcastWaitUnits } from '@jeiger/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.fn();
const rawApiFetch = vi.fn();
const revalidatePath = vi.fn();
const requireGroupPermission = vi.fn();

const redirect = vi.fn((to: string) => {
  throw new Error(`NEXT_REDIRECT ${to}`);
});
vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({ redirect: (to: string) => redirect(to) }));
vi.mock('next/cache', () => ({ revalidatePath: (path: string) => revalidatePath(path) }));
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
    assertCsrf: async () => undefined,
  };
});
vi.mock('@/lib/server/memberships', () => ({ requireMembership: vi.fn() }));
vi.mock('@/lib/server/session', () => ({ accessToken: async () => 'token' }));
vi.mock('@/lib/server/groups', () => ({
  requireGroupPermission: (...args: unknown[]) => requireGroupPermission(...args),
}));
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
const { sendGroupBroadcastAction } = await import('@/actions/broadcast.actions');
const { GET: exportMembers } = await import('@/app/api/broadcasts/export/route');
const { broadcastsPath, membersExportHref } = await import('@/lib/broadcast-form');
const groupBroadcastsPath = (id: string): string => broadcastsPath({ type: 'group', id });
const groupMembersExportHref = (id: string): string => membersExportHref({ type: 'group', id });

const GROUP = '44444444-2222-4333-8444-666666666666';
const SENT = '55555555-5555-4555-8555-555555555555';
const ANA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const KEY = 'b4f6a1c2-0d3e-4f5a-9b8c-7d6e5f4a3b2c';

const view = {
  id: SENT,
  subjectType: 'group',
  subjectId: GROUP,
  senderUserId: ANA,
  audience: 'members',
  title: 'Saturday run',
  body: 'Gate at nine.',
  status: 'queued',
  createdAt: '2026-09-25T10:00:00.000Z',
  completedAt: null,
  tracking: { targeted: 4, notified: 0, inboxDelivered: 0, inboxRead: 0, opened: 0 },
};

function composed(fields: Record<string, string | readonly string[]> = {}): FormData {
  const form = new FormData();
  form.set('csrf', 'c');
  form.set('groupId', GROUP);
  form.set('idempotencyKey', KEY);
  form.set('audience', 'members');
  form.set('title', 'Saturday run');
  form.set('body', 'Gate at nine.');
  for (const [name, value] of Object.entries(fields)) {
    form.delete(name);
    if (typeof value === 'string') form.set(name, value);
    else for (const one of value) form.append(name, one);
  }
  return form;
}

beforeEach(() => {
  apiFetch.mockReset();
  rawApiFetch.mockReset();
  redirect.mockClear();
  revalidatePath.mockClear();
  requireGroupPermission.mockReset();
  requireGroupPermission.mockResolvedValue({ ok: true, token: 'token', group: {} });
});

describe('sendGroupBroadcastAction', () => {
  it('asks the broadcast permission at the form’s group, then sends members about it', async () => {
    apiFetch.mockResolvedValueOnce(view);
    await expect(
      sendGroupBroadcastAction(undefined, composed({ subjectType: 'event', userIds: [ANA] })),
    ).rejects.toThrow(`NEXT_REDIRECT ${groupBroadcastsPath(GROUP)}?sent=${SENT}`);
    expect(requireGroupPermission).toHaveBeenCalledWith(GROUP, 'permission.group.broadcast');
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: '/broadcasts',
        idempotencyKey: KEY,
        body: {
          subjectType: 'group',
          subjectId: GROUP,
          audience: { kind: 'members' },
          title: 'Saturday run',
          body: 'Gate at nine.',
        },
      }),
    );
    expect(revalidatePath).toHaveBeenCalledWith(groupBroadcastsPath(GROUP));
  });

  it('names the people only for a picked segment, and refuses an empty one locally', async () => {
    apiFetch.mockResolvedValueOnce({ ...view, audience: 'custom' });
    await expect(
      sendGroupBroadcastAction(undefined, composed({ audience: 'custom', userIds: [ANA] })),
    ).rejects.toThrow('NEXT_REDIRECT');
    expect(apiFetch.mock.calls[0]?.[0]).toMatchObject({
      body: { audience: { kind: 'custom', userIds: [ANA] } },
    });

    const empty = await sendGroupBroadcastAction(undefined, composed({ audience: 'custom' }));
    expect(empty.ok ? [] : empty.fieldErrors.map((error) => error.path)).toContain(
      'audience.userIds',
    );
    expect(apiFetch).toHaveBeenCalledTimes(1);
  });

  it('writes nothing for somebody who lost the permission', async () => {
    requireGroupPermission.mockResolvedValueOnce({ ok: false, reason: 'forbidden' });
    expect(await sendGroupBroadcastAction(undefined, composed())).toMatchObject({
      ok: false,
      code: 'forbidden',
    });
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('keeps the throttle’s wait and the field errors', async () => {
    apiFetch.mockRejectedValueOnce(
      new ApiError(429, {
        code: 'rate_limited',
        message: 'You have already sent 10 broadcasts in 24 hours.',
        fieldErrors: [],
        details: {
          reason: 'throttled',
          scope: 'sender',
          resetsAt: '2026-09-26T08:00:00.000Z',
          max: 10,
          windowHours: 24,
        },
      }),
    );
    expect(await sendGroupBroadcastAction(undefined, composed())).toMatchObject({
      code: 'throttled',
      details: { scope: 'sender', resetsAt: '2026-09-26T08:00:00.000Z', max: '10' },
    });

    apiFetch.mockRejectedValueOnce(
      new ApiError(422, {
        code: 'validation_failed',
        message: 'The broadcast could not be sent as written.',
        fieldErrors: [],
        details: {
          reason: 'invalid',
          fieldErrors: [{ field: 'body', code: 'too_long', message: 'Too long.' }],
        },
      }),
    );
    expect(await sendGroupBroadcastAction(undefined, composed())).toMatchObject({
      code: 'invalid',
      fieldErrors: [{ path: 'body', code: 'too_long', message: 'Too long.' }],
    });
  });
});

describe('the member export relay', () => {
  const at = (href: string) => new Request(`https://business.jeiger.test${href}`);

  it('refuses a group the account does not run exactly as it refuses a made-up id', async () => {
    requireGroupPermission.mockResolvedValueOnce({ ok: false, reason: 'not_an_organizer' });
    const notMine = await exportMembers(at(groupMembersExportHref(GROUP)));
    const madeUp = await exportMembers(at('/api/broadcasts/export?groupId=nope'));
    expect([notMine.status, madeUp.status]).toEqual([404, 404]);
    expect(await notMine.text()).toBe(await madeUp.text());
    expect(rawApiFetch).not.toHaveBeenCalled();
  });

  it('passes the CSV through with a name built from the checked id', async () => {
    rawApiFetch.mockResolvedValueOnce(new Response('"user_id"\r\n', { status: 200 }));
    const response = await exportMembers(at(groupMembersExportHref(GROUP)));
    expect(response.status).toBe(200);
    expect(response.headers.get('content-disposition')).toBe(
      `attachment; filename="group-${GROUP}-members.csv"`,
    );
    expect(rawApiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        path: `/broadcasts/audience/export?subjectType=group&subjectId=${GROUP}&audience=members`,
      }),
    );
  });
});

describe('the copy', () => {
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
    translate(`groups.broadcasts.${key}`, values);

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
