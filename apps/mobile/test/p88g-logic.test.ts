/**
 * The phone's broadcast and Talk modules (`NOT-1`, `SOC-4`; P88g).
 *
 * `dating-api.test.ts`' shape: mock `@/lib/api/client`'s `api`, keep the real
 * error classes, and assert the request that goes out and what a status means.
 * The wording is held to the contracts' refusal reader — which refusal an
 * answer is belongs there, and a phone that decided it separately could word
 * one refusal two ways.
 */

import {
  BROADCAST_DEEP_LINK_TEMPLATE,
  FORUM_REFUSALS,
  broadcastPath,
  type ErrorEnvelope,
} from '@jeiger/contracts';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const mockApi = jest.fn();
const mockApiVoid = jest.fn();
jest.mock('@/lib/api/client', () => {
  const actual = jest.requireActual<typeof import('@/lib/api/client')>('@/lib/api/client');
  return {
    ...actual,
    api: (...args: unknown[]) => mockApi(...args),
    apiVoid: (...args: unknown[]) => mockApiVoid(...args),
  };
});

import { ApiError, NetworkError } from '@/lib/api/client';
import { receivedBroadcast } from '@/lib/api/broadcasts';
import {
  FORUM_REPLY_PAGE_SIZE,
  forumBoard,
  forumCategoryGroups,
  forumCities,
  forumRepliesUpTo,
  forumReportReasons,
  forumRules,
  forumThread,
  reportPost,
  startThread,
  withdrawReply,
} from '@/lib/api/forum';
import { pathFromDeepLink } from '@/lib/deep-links';
import { forumProblemOf, waitSentence } from '@/lib/forum-copy';
import { idParam, newThreadRoute, signInRoute, sortParam } from '@/lib/forum-routes';
import { returnPath } from '@/lib/return-path';

const ID = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const NOW = new Date('2026-09-25T12:00:00.000Z');

function failure(
  status: number,
  details: Record<string, unknown> = {},
  message = 'The API said so.',
  fieldErrors: { path: string; code: string; message: string }[] = [],
): ApiError {
  return new ApiError(status, {
    code: 'x',
    message,
    fieldErrors,
    details,
  } as unknown as ErrorEnvelope);
}

const pathOf = (call: number): string => (mockApi.mock.calls[call] as [{ path: string }])[0].path;

beforeEach(() => {
  mockApi.mockReset();
  mockApiVoid.mockReset();
});

/* ------------------------------------------------------------ broadcasts */

describe('the received broadcast', () => {
  it('reads GET /me/broadcasts/:id and answers null for a 404 — "missing" and "not yours" alike', async () => {
    mockApi.mockResolvedValueOnce({ id: ID(1) });
    await receivedBroadcast(ID(1));
    expect(pathOf(0)).toBe(`/me/broadcasts/${ID(1)}`);

    mockApi.mockRejectedValueOnce(failure(404));
    expect(await receivedBroadcast(ID(1))).toBeNull();
  });

  it('throws a 401, so the screen can ask for a session rather than say "not found"', async () => {
    mockApi.mockRejectedValueOnce(failure(401));
    await expect(receivedBroadcast(ID(1))).rejects.toMatchObject({ status: 401 });
  });

  it('is the screen the seeded deep link lands on, through a push and a sign-in', () => {
    // The template the seeded copy writes, as a push delivers it, routes here…
    const path = BROADCAST_DEEP_LINK_TEMPLATE.replace('{{broadcastId}}', ID(9));
    expect(pathFromDeepLink(`jeiger:/${path}`)).toBe(broadcastPath(ID(9)));
    expect(pathFromDeepLink(`https://jeiger.app${path}`, 'https://jeiger.app')).toBe(path);
    // …and Expo Router maps that path to this file. Moving it breaks every push.
    expect(existsSync(join(__dirname, '..', 'app', 'broadcasts', '[broadcastId].tsx'))).toBe(true);
    // A signed-out reader comes back to the same broadcast after signing in.
    expect(returnPath(broadcastPath(ID(9)))).toBe(`/broadcasts/${ID(9)}`);
  });
});

/* ------------------------------------------------------------ forum reads */

describe('the forum reads', () => {
  it('asks the rules for a city, and for no city without a parameter', async () => {
    mockApi.mockResolvedValue({ open: true, canPost: true, titleMax: 1, bodyMax: 1, replyMax: 1 });
    await forumRules(ID(2));
    await forumRules();
    expect(pathOf(0)).toBe(`/forum/rules?cityId=${ID(2)}`);
    expect(pathOf(1)).toBe('/forum/rules');
  });

  it('pages the board with only the filters that are set', async () => {
    mockApi.mockResolvedValueOnce({ items: [], total: 0, sort: 'newest' });
    await forumBoard({ cityId: ID(3), sort: 'newest', offset: 20 });
    expect(pathOf(0)).toBe(`/forum/threads?limit=20&offset=20&cityId=${ID(3)}&sort=newest`);
  });

  it('reads a 404 board as an empty board, and a 404 thread as missing', async () => {
    mockApi.mockRejectedValueOnce(failure(404));
    expect(await forumBoard({ offset: 0 })).toEqual({ items: [], total: 0, sort: 'activity' });
    mockApi.mockRejectedValueOnce(failure(404));
    expect(await forumThread(ID(4))).toBeNull();
  });

  it('throws anything else — a 500 drawn as an empty board is the failure nobody reports', async () => {
    mockApi.mockRejectedValueOnce(failure(500));
    await expect(forumBoard({ offset: 0 })).rejects.toBeInstanceOf(ApiError);
  });

  it('reads replies up to a count: the first page, then every other page it needs', async () => {
    const reply = (n: number) => ({ id: ID(100 + n) });
    const total = 120;
    mockApi.mockImplementation(async ({ path }: { path: string }) => {
      const offset = Number(/offset=(\d+)/u.exec(path)?.[1]);
      const items = Array.from(
        { length: Math.max(0, Math.min(FORUM_REPLY_PAGE_SIZE, total - offset)) },
        (_, index) => reply(offset + index),
      );
      return { items, total };
    });

    const page = await forumRepliesUpTo(ID(5), 51);
    expect(page?.items).toHaveLength(100);
    expect(page?.total).toBe(total);
    expect(mockApi.mock.calls.map((_, index) => /offset=(\d+)/u.exec(pathOf(index))?.[1])).toEqual([
      '0',
      '50',
    ]);

    mockApi.mockClear();
    expect((await forumRepliesUpTo(ID(5), 0))?.items).toHaveLength(50);
    expect(mockApi).toHaveBeenCalledTimes(1);
  });

  it('keeps each reply once when one moved a page between the reads', async () => {
    // The first page says 52, so offset 50 is asked; by then a reply has shifted
    // the list and the second page repeats the last one it already had.
    mockApi
      .mockResolvedValueOnce({ items: [{ id: ID(1) }, { id: ID(2) }], total: 52 })
      .mockResolvedValueOnce({ items: [{ id: ID(2) }, { id: ID(3) }], total: 53 });
    const page = await forumRepliesUpTo(ID(5), 60);
    expect(page?.items.map((item) => item.id)).toEqual([ID(1), ID(2), ID(3)]);
    expect(page?.total).toBe(53);
  });

  it('offers only supported cities, and an empty picker when geo cannot answer', async () => {
    mockApi.mockResolvedValueOnce({ items: [], total: 0 });
    await forumCities();
    expect(pathOf(0)).toBe('/geo/locations?kind=city&supported=true&limit=100');
    mockApi.mockRejectedValueOnce(new NetworkError());
    expect(await forumCities()).toEqual({ cities: [], total: 0 });
  });

  it('groups every active category by kind in the tree order contracts decide', async () => {
    mockApi.mockResolvedValueOnce([
      { id: ID(11), kind: 'business', parentId: ID(10), name: 'Pizza', status: 'active' },
      { id: ID(10), kind: 'business', parentId: null, name: 'Restaurants', status: 'active' },
      { id: ID(12), kind: 'event', parentId: null, name: 'Talks', status: 'active' },
      { id: ID(13), kind: 'event', parentId: null, name: 'Retired', status: 'inactive' },
    ]);
    const groups = await forumCategoryGroups();
    expect(
      groups.map((group) => [group.kind, group.options.map((o) => [o.name, o.depth])]),
    ).toEqual([
      [
        'business',
        [
          ['Restaurants', 0],
          ['Pizza', 1],
        ],
      ],
      ['event', [['Talks', 0]]],
    ]);
  });
});

/* ----------------------------------------------------------- forum writes */

describe('the forum writes', () => {
  it('refuses a malformed thread before it leaves the phone', async () => {
    await expect(
      startThread({ cityId: 'not-an-id', categoryId: ID(1), title: 't', body: 'b' }),
    ).rejects.toThrow();
    expect(mockApi).not.toHaveBeenCalled();
  });

  it('files a report as `other` with the note, and leaves an empty note out', async () => {
    mockApi.mockResolvedValue({ caseId: ID(7) });
    await reportPost('reply', ID(8), { reason: 'other', note: '  rude  ' });
    await reportPost('thread', ID(9), { reason: 'spam', note: '   ' });
    const [first, second] = mockApi.mock.calls as [
      [{ path: string; body: unknown }],
      [{ path: string; body: unknown }],
    ];
    expect(first[0]).toMatchObject({
      path: `/forum/replies/${ID(8)}/reports`,
      body: { reason: 'other', note: 'rude' },
    });
    expect(second[0]).toMatchObject({
      path: `/forum/threads/${ID(9)}/reports`,
      body: { reason: 'spam' },
    });
  });

  it('reads the talk_post reasons, and an empty list when they cannot be read', async () => {
    mockApi.mockResolvedValueOnce({
      items: [{ key: 'spam', label: 'Spam', requiresNote: false, position: 1 }],
    });
    expect(await forumReportReasons()).toEqual([
      { key: 'spam', label: 'Spam', requiresNote: false },
    ]);
    expect(pathOf(0)).toBe('/report-reasons?entityType=talk_post');
    mockApi.mockRejectedValueOnce(failure(401));
    expect(await forumReportReasons()).toEqual([]);
  });

  it('withdraws a reply with a DELETE', async () => {
    await withdrawReply(ID(3));
    expect(mockApiVoid).toHaveBeenCalledWith({ method: 'DELETE', path: `/forum/replies/${ID(3)}` });
  });
});

/* -------------------------------------------------------------- wording */

describe('forumProblemOf', () => {
  const word = (caught: unknown) => forumProblemOf(caught, 'Fallback.', NOW);

  it('says the flag, the lock and the tombstone in the web’s words', () => {
    expect(word(failure(403, { reason: 'flag' })).message).toBe(
      "This city's board is not taking new posts right now.",
    );
    expect(word(failure(409, { reason: 'locked' })).message).toBe(
      'A moderator locked this thread.',
    );
    expect(word(failure(410)).message).toBe('This post was withdrawn or removed.');
  });

  it('never guesses a 403 it does not recognise to be the flag', () => {
    expect(word(failure(403, { reason: 'csrf' }, 'Not allowed.')).message).toBe('Not allowed.');
  });

  it('words a spent allowance with the limit and the wait, rounded up', () => {
    const quota = failure(403, {
      reason: 'quota',
      max: 5,
      resetsAt: '2026-09-25T15:20:30.000Z',
    });
    expect(word(quota).message).toBe(
      "You have reached today's limit of 5. You can post again in 3 hours 21 minutes.",
    );
  });

  it('binds a 422’s detail field errors and a 400’s envelope errors to their fields', () => {
    const invalid = failure(422, {
      fieldErrors: [{ field: 'title', code: 'too_long', message: 'At most 120 characters.' }],
    });
    expect(word(invalid)).toEqual({
      message: 'Please check the fields marked above.',
      fields: { title: 'At most 120 characters.' },
    });
    const pipe = failure(400, {}, 'Validation failed', [
      { path: 'body', code: 'too_big', message: 'Too long.' },
    ]);
    expect(word(pipe).fields).toEqual({ body: 'Too long.' });
  });

  it('asks for a session on a 401, keeps the network sentence, and hides a 5xx', () => {
    expect(word(failure(401)).message).toBe('Please sign in to take part in Talk.');
    expect(word(new NetworkError()).message).toMatch(/Could not reach JEIGER/u);
    expect(word(failure(503, {}, 'An unexpected error occurred')).message).toBe('Fallback.');
    expect(word(new Error('boom')).message).toBe('Fallback.');
  });

  it('has a sentence of its own for every refusal contracts name but the two it passes on', () => {
    /*
     * One answer per refusal, built the way the API sends it, and read back
     * through `forumRefusalOf` itself — so a refusal added to the catalogue
     * without a phone sentence fails here rather than reading as the API's
     * generic words. `not_found` and `other` keep the API's sentence by design.
     */
    const answers: Record<(typeof FORUM_REFUSALS)[number], ApiError> = {
      flag: failure(403, { reason: 'flag' }),
      quota: failure(403, { reason: 'quota', max: 1, resetsAt: '2026-09-25T13:00:00.000Z' }),
      not_author: failure(403, { reason: 'not_author' }),
      own_post: failure(403, { reason: 'own_post' }),
      locked: failure(409, { reason: 'locked' }),
      gone: failure(410),
      not_found: failure(404),
      invalid: failure(422, { fieldErrors: [{ field: 'body', message: 'Too long.' }] }),
      throttled: failure(429),
      other: failure(403, { reason: 'suspended' }),
    };
    for (const refusal of FORUM_REFUSALS) {
      const message = word(answers[refusal]).message;
      if (refusal === 'not_found' || refusal === 'other') expect(message).toBe('The API said so.');
      else expect(message).not.toBe('The API said so.');
    }
  });
});

describe('waitSentence', () => {
  it('words only the units that are not zero', () => {
    expect(waitSentence(new Date('2026-09-26T12:00:00.000Z'), NOW)).toBe('24 hours');
    expect(waitSentence(new Date('2026-09-25T12:45:00.000Z'), NOW)).toBe('45 minutes');
    expect(waitSentence(new Date('2026-09-25T13:01:00.000Z'), NOW)).toBe('1 hour 1 minute');
    expect(waitSentence(new Date('2026-09-25T11:00:00.000Z'), NOW)).toBe('a moment');
  });
});

/* --------------------------------------------------------------- routes */

describe('the route parameters', () => {
  it('ignores a hand-edited filter rather than sending it to be refused', () => {
    expect(idParam(ID(1))).toBe(ID(1));
    expect(idParam('not-an-id')).toBeUndefined();
    expect(idParam([ID(2), ID(3)])).toBe(ID(2));
    expect(sortParam('most_replies')).toBe('most_replies');
    expect(sortParam('banana')).toBeUndefined();
  });

  it('carries the board’s city and category to the composer, and back through sign-in', () => {
    expect(newThreadRoute()).toBe('/talk/new');
    expect(newThreadRoute(ID(1), ID(2))).toBe(`/talk/new?city=${ID(1)}&category=${ID(2)}`);
    expect(
      returnPath(decodeURIComponent(signInRoute(newThreadRoute(ID(1))).split('next=')[1]!)),
    ).toBe(`/talk/new?city=${ID(1)}`);
  });
});
