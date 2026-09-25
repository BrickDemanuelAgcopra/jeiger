/* oxlint-disable no-await-in-loop -- the loops walk refusal cases one at a
   time against one shared fake store; running them concurrently would make
   each case's state depend on the others'. */
/**
 * The Talk forum's rules (P88b · TASK-088b; `SOC-4`; ADR-113).
 *
 * Acceptance: **thread/reply lifecycle tests; report reaches trust; flag off
 * refuses new posts only.** Each of those is a `describe` here, against a fake
 * store that holds the schema's invariants (`forum-fakes.ts`); the SQL itself
 * is `test/integration/forum.integration.test.ts`.
 */

import { NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { DomainEventEnvelope } from '@jeiger/contracts';

import type { DataRightsContributor } from '../../../src/infra/data-rights/data-rights.types.js';
import { TrustReportRefusedError } from '../../../src/modules/trust/reports/trust-reports.port.js';
import { AdminForumController } from '../../../src/modules/social/forum/admin-forum.controller.js';
import { ForumRejectedError } from '../../../src/modules/social/forum/forum-errors.js';
import { ForumDataRightsContributor } from '../../../src/modules/social/forum/forum-data-rights.contributor.js';
import { ForumEnforcementListener } from '../../../src/modules/social/forum/forum-enforcement.listener.js';
import { ForumService } from '../../../src/modules/social/forum/forum.service.js';
import {
  AUTHOR,
  BLOCKED,
  CITY,
  CLOSED_CITY,
  FOOD,
  ITALIAN,
  MODERATOR,
  NIGHTLIFE,
  OTHER_CITY,
  READER,
  RETIRED,
  STATE,
  FakeForumStore,
  fakeCategories,
  fakeConfig,
  fakeGraph,
  fakeLocations,
  fakeNames,
  fakeTrust,
} from './support/forum-fakes.js';

const principal = (id: string) => ({ id }) as never;
const MISSING = '99999999-9999-4999-8999-999999999999';

function harness(
  options: {
    flagOn?: boolean | ((context: { country?: string }) => boolean);
    config?: Record<string, unknown>;
    trust?: ReturnType<typeof fakeTrust> | null;
  } = {},
) {
  const store = new FakeForumStore();
  const config = fakeConfig(options.config ?? {});
  const flag = options.flagOn ?? true;
  const flags = {
    isOn: vi.fn(async (_key: string, context: { country?: string }) =>
      typeof flag === 'function' ? flag(context) : flag,
    ),
  };
  const locations = fakeLocations();
  const categories = fakeCategories();
  const graph = fakeGraph();
  const trust = options.trust === undefined ? fakeTrust() : options.trust;
  const service = new ForumService(
    store as never,
    config as never,
    flags as never,
    locations as never,
    categories as never,
    fakeNames() as never,
    graph as never,
    trust as never,
  );
  return { service, store, config, flags, categories, trust };
}

type Harness = ReturnType<typeof harness>;

const post = (
  overrides: Partial<Record<'cityId' | 'categoryId' | 'title' | 'body', string>> = {},
) => ({
  cityId: CITY,
  categoryId: ITALIAN,
  title: 'Where is the best carbonara?',
  body: 'Somewhere near the river, ideally.',
  ...overrides,
});

async function refusal(run: () => Promise<unknown>): Promise<ForumRejectedError> {
  try {
    await run();
  } catch (error) {
    if (error instanceof ForumRejectedError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
}

function envelope(payload: Record<string, unknown>): DomainEventEnvelope {
  return { payload } as unknown as DomainEventEnvelope;
}

async function threadWithReply(h: Harness) {
  const thread = await h.service.create(principal(AUTHOR), post());
  const reply = await h.service.reply(principal(READER), thread.id, 'Try the place on Elm Street.');
  return { thread, reply };
}

/* ----------------------------------------------------------- the lifecycle */

describe('a thread’s lifecycle', () => {
  it('starts on its city’s board, filed under its category and every ancestor of it', async () => {
    const h = harness();
    const thread = await h.service.create(principal(AUTHOR), post());

    expect(thread).toMatchObject({
      status: 'published',
      city: { id: CITY, name: 'London' },
      category: { id: ITALIAN, name: 'Italian' },
      author: { id: AUTHOR },
      replyCount: 0,
      canEdit: true,
      canDelete: true,
      canReply: true,
      // You cannot report what you wrote.
      canReport: false,
    });

    const onCity = await h.service.board(null, { cityId: CITY });
    const onFood = await h.service.board(null, { categoryId: FOOD });
    const onNightlife = await h.service.board(null, { categoryId: NIGHTLIFE });
    const elsewhere = await h.service.board(null, { cityId: OTHER_CITY });
    expect(onCity.items.map((item) => item.id)).toEqual([thread.id]);
    // Browsing Food shows the thread filed under Italian.
    expect(onFood.items.map((item) => item.id)).toEqual([thread.id]);
    expect(onNightlife.items).toEqual([]);
    expect(elsewhere.items).toEqual([]);
  });

  it('is read by a signed-out visitor, who may do nothing with it', async () => {
    const h = harness();
    const { thread } = await threadWithReply(h);
    const view = await h.service.get(null, thread.id);
    expect(view).toMatchObject({ canEdit: false, canReply: false, canReport: false });
    const replies = await h.service.replies(null, thread.id, {});
    expect(replies.items).toHaveLength(1);
  });

  it('counts replies in the write’s transaction and moves its activity with them', async () => {
    const h = harness();
    const first = await h.service.create(principal(AUTHOR), post({ title: 'First' }));
    const second = await h.service.create(principal(AUTHOR), post({ title: 'Second' }));
    expect((await h.service.board(null, { sort: 'activity' })).items.map((t) => t.id)).toEqual([
      second.id,
      first.id,
    ]);

    await h.service.reply(principal(READER), first.id, 'A reply.');
    const board = await h.service.board(null, { sort: 'activity' });
    expect(board.items.map((t) => t.id)).toEqual([first.id, second.id]);
    expect(board.items[0]?.replyCount).toBe(1);
    // The parent was locked before the reply was written.
    expect(h.store.locks).toContain(first.id);
  });

  it('is reworded by its author, and by nobody else', async () => {
    const h = harness();
    const thread = await h.service.create(principal(AUTHOR), post());
    const edited = await h.service.update(principal(AUTHOR), thread.id, {
      title: 'Carbonara, again',
    });
    expect(edited.title).toBe('Carbonara, again');
    expect(edited.editedAt).not.toBeNull();

    expect(
      (await refusal(async () => h.service.update(principal(READER), thread.id, { title: 'Mine' })))
        .reason,
    ).toBe('not_author');
  });

  it('leaves a bodiless tombstone when withdrawn with replies, and the replies stay', async () => {
    const h = harness();
    const { thread, reply } = await threadWithReply(h);

    await h.service.delete(principal(AUTHOR), thread.id);

    const view = await h.service.get(null, thread.id);
    expect(view).toMatchObject({ status: 'deleted', title: null, body: null, author: null });
    // Still on the board: the replies are other people's words.
    expect((await h.service.board(null, { cityId: CITY })).items.map((t) => t.id)).toEqual([
      thread.id,
    ]);
    expect((await h.service.replies(null, thread.id, {})).items.map((r) => r.id)).toEqual([
      reply.id,
    ]);
    // A tombstone cannot be edited or answered.
    expect(
      (await refusal(async () => h.service.update(principal(AUTHOR), thread.id, { body: 'x' })))
        .reason,
    ).toBe('gone');
    expect(
      (await refusal(async () => h.service.reply(principal(READER), thread.id, 'Hello?'))).reason,
    ).toBe('gone');
  });

  it('is removed outright when withdrawn before anybody answered', async () => {
    const h = harness();
    const thread = await h.service.create(principal(AUTHOR), post());
    await h.service.delete(principal(AUTHOR), thread.id);
    expect((await refusal(async () => h.service.get(null, thread.id))).reason).toBe('not_found');
    // Idempotent for the author, refused to anybody else.
    const other = await h.service.create(principal(AUTHOR), post({ title: 'Another' }));
    expect((await refusal(async () => h.service.delete(principal(READER), other.id))).reason).toBe(
      'not_author',
    );
  });

  it('drops a tombstone from the board once its last reply is withdrawn', async () => {
    const h = harness();
    const { thread, reply } = await threadWithReply(h);
    await h.service.delete(principal(AUTHOR), thread.id);

    await h.service.deleteReply(principal(READER), reply.id);

    expect((await h.service.get(null, thread.id)).replyCount).toBe(0);
    expect((await h.service.board(null, { cityId: CITY })).items).toEqual([]);
  });
});

describe('a reply’s lifecycle', () => {
  it('is reworded by its author only', async () => {
    const h = harness();
    const { reply } = await threadWithReply(h);
    const edited = await h.service.updateReply(principal(READER), reply.id, 'Try Elm Street, 5th.');
    expect(edited).toMatchObject({ body: 'Try Elm Street, 5th.', canEdit: true });
    expect(edited.editedAt).not.toBeNull();
    expect(
      (await refusal(async () => h.service.updateReply(principal(AUTHOR), reply.id, 'no'))).reason,
    ).toBe('not_author');
  });

  it('is gone when withdrawn — nothing hangs off a reply — and the count follows', async () => {
    const h = harness();
    const { thread, reply } = await threadWithReply(h);
    expect(
      (await refusal(async () => h.service.deleteReply(principal(AUTHOR), reply.id))).reason,
    ).toBe('not_author');
    await h.service.deleteReply(principal(READER), reply.id);
    expect((await h.service.replies(null, thread.id, {})).items).toEqual([]);
    expect((await h.service.get(null, thread.id)).replyCount).toBe(0);
    // Again: nothing to do, and no error.
    await expect(h.service.deleteReply(principal(READER), reply.id)).resolves.toBeUndefined();
  });

  it('stays in place as a tombstone when a moderator removes it', async () => {
    const h = harness();
    const { thread, reply } = await threadWithReply(h);
    await h.service.applyRemoval('reply', reply.id, MODERATOR, 'Spam link');

    const replies = await h.service.replies(null, thread.id, {});
    expect(replies.items).toEqual([
      expect.objectContaining({ id: reply.id, status: 'removed', body: null, author: null }),
    ]);
    expect((await h.service.get(null, thread.id)).replyCount).toBe(0);
    expect(
      (await refusal(async () => h.service.updateReply(principal(READER), reply.id, 'x'))).reason,
    ).toBe('gone');
    expect(
      (await refusal(async () => h.service.deleteReply(principal(READER), reply.id))).reason,
    ).toBe('gone');
  });
});

/* ----------------------------------------------------------------- the flag */

describe('with talk_forum off, only new posts are refused', () => {
  async function seededThenOff() {
    let on = true;
    const h = harness({ flagOn: () => on });
    const { thread, reply } = await threadWithReply(h);
    on = false;
    return { h, thread, reply };
  }

  it('refuses a new thread and a new reply with 403 flag', async () => {
    const { h, thread } = await seededThenOff();
    expect((await refusal(async () => h.service.create(principal(AUTHOR), post()))).reason).toBe(
      'flag',
    );
    expect(
      (await refusal(async () => h.service.reply(principal(READER), thread.id, 'More?'))).reason,
    ).toBe('flag');
    // Nothing was written by either refusal.
    expect(h.store.threads.size).toBe(1);
    expect(h.store.replyRows.size).toBe(1);
  });

  it('still reads, edits, withdraws and reports what already exists', async () => {
    const { h, thread, reply } = await seededThenOff();

    expect((await h.service.board(null, { cityId: CITY })).items).toHaveLength(1);
    expect((await h.service.get(principal(READER), thread.id)).canReply).toBe(false);
    expect((await h.service.replies(null, thread.id, {})).items).toHaveLength(1);
    await expect(
      h.service.update(principal(AUTHOR), thread.id, { title: 'Edited while off' }),
    ).resolves.toMatchObject({
      title: 'Edited while off',
    });
    await expect(
      h.service.updateReply(principal(READER), reply.id, 'Edited too'),
    ).resolves.toBeDefined();
    await expect(
      h.service.report(principal(AUTHOR), { kind: 'reply', id: reply.id }, { reason: 'spam' }),
    ).resolves.toEqual({
      caseId: 'case-1',
    });
    await h.service.deleteReply(principal(READER), reply.id);
    await h.service.delete(principal(AUTHOR), thread.id);
    expect(h.store.threads.size).toBe(0);
  });

  it('tells a composer the forum is closed rather than refusing the read', async () => {
    const { h } = await seededThenOff();
    await expect(h.service.rules(principal(AUTHOR), CITY)).resolves.toMatchObject({
      open: false,
      canPost: false,
    });
  });

  it('is asked for the thread’s city — the country and the caller — not the platform', async () => {
    const h = harness({ flagOn: (context) => context.country === 'GB' });
    await h.service.create(principal(AUTHOR), post());
    expect(h.flags.isOn).toHaveBeenCalledWith('talk_forum', { userId: AUTHOR, country: 'GB' });
    // Without a board the flag has no country to match, so a country rollout reads closed.
    await expect(h.service.rules(principal(AUTHOR))).resolves.toMatchObject({ open: false });
    await expect(h.service.rules(principal(AUTHOR), CITY)).resolves.toMatchObject({
      open: true,
      canPost: true,
    });
    await expect(h.service.rules(null, CITY)).resolves.toMatchObject({
      open: true,
      canPost: false,
    });
  });
});

/* -------------------------------------------------------------- validation */

describe('what a thread is filed under, and how long it may be', () => {
  it('refuses a place that is not a supported city, field by field', async () => {
    const h = harness();
    for (const [cityId, code] of [
      [STATE, 'not_a_city'],
      [MISSING, 'not_found'],
      [CLOSED_CITY, 'unsupported'],
    ] as const) {
      const error = await refusal(async () =>
        h.service.create(principal(AUTHOR), post({ cityId })),
      );
      expect(error.reason).toBe('invalid');
      expect(error.details?.['fieldErrors']).toEqual([
        expect.objectContaining({ field: 'cityId', code }),
      ]);
    }
  });

  it('refuses a category the taxonomy does not have or has switched off', async () => {
    const h = harness();
    for (const [categoryId, code] of [
      [RETIRED, 'inactive'],
      [MISSING, 'not_found'],
    ] as const) {
      const error = await refusal(async () =>
        h.service.create(principal(AUTHOR), post({ categoryId })),
      );
      expect(error.details?.['fieldErrors']).toEqual([
        expect.objectContaining({ field: 'categoryId', code }),
      ]);
    }
  });

  it('holds the text to the city’s forum.limits, not the wire ceiling, and says which field', async () => {
    const h = harness({
      config: {
        'forum.limits': {
          threadsPerDay: 5,
          repliesPerDay: 5,
          titleMax: 20,
          bodyMax: 100,
          replyMax: 50,
        },
      },
    });
    const error = await refusal(async () =>
      h.service.create(principal(AUTHOR), post({ title: 'x'.repeat(21), body: '   ' })),
    );
    expect(error.details?.['fieldErrors']).toEqual([
      expect.objectContaining({ field: 'title', code: 'too_long' }),
      expect.objectContaining({ field: 'body', code: 'required' }),
    ]);
    // Resolved for the thread's region.
    expect(h.config.contexts).toContainEqual({ key: 'forum.limits', context: { region: 'GB' } });

    const thread = await h.service.create(principal(AUTHOR), post({ title: 'Short enough' }));
    const tooLong = await refusal(async () =>
      h.service.reply(principal(READER), thread.id, 'y'.repeat(51)),
    );
    expect(tooLong.details?.['fieldErrors']).toEqual([
      expect.objectContaining({ field: 'body', code: 'too_long' }),
    ]);
  });

  it('refuses the post past the day’s allowance, saying when it frees, and not after a day', async () => {
    const h = harness({
      config: {
        'forum.limits': {
          threadsPerDay: 2,
          repliesPerDay: 1,
          titleMax: 200,
          bodyMax: 1000,
          replyMax: 500,
        },
      },
    });
    const first = await h.service.create(principal(AUTHOR), post({ title: 'One' }));
    await h.service.create(principal(AUTHOR), post({ title: 'Two' }));

    const error = await refusal(async () =>
      h.service.create(principal(AUTHOR), post({ title: 'Three' })),
    );
    expect(error.reason).toBe('quota');
    const oldest = h.store.threads.get(first.id)?.createdAt.getTime() ?? 0;
    expect(error.details).toMatchObject({
      max: 2,
      resetsAt: new Date(oldest + 86_400_000).toISOString(),
    });

    await h.service.reply(principal(READER), first.id, 'One reply');
    expect(
      (await refusal(async () => h.service.reply(principal(READER), first.id, 'Two'))).reason,
    ).toBe('quota');

    h.store.backdate(AUTHOR, 2);
    await expect(
      h.service.create(principal(AUTHOR), post({ title: 'Three' })),
    ).resolves.toBeDefined();
  });
});

/* ------------------------------------------------------------ locks, blocks */

describe('a locked thread', () => {
  it('refuses every reply, its author’s too, and reopens on unlock', async () => {
    const h = harness();
    const thread = await h.service.create(principal(AUTHOR), post());
    const audit = vi.fn(async () => undefined);

    expect(await h.service.setLocked(thread.id, MODERATOR, true, audit)).toBe(true);
    expect(await h.service.setLocked(thread.id, MODERATOR, true, audit)).toBe(false);
    // One audit row for one decision, however many clicks.
    expect(audit).toHaveBeenCalledTimes(1);

    expect((await h.service.get(principal(READER), thread.id)).canReply).toBe(false);
    for (const who of [READER, AUTHOR]) {
      expect(
        (await refusal(async () => h.service.reply(principal(who), thread.id, 'Hello'))).reason,
      ).toBe('locked');
    }
    await h.service.setLocked(thread.id, MODERATOR, false);
    await expect(h.service.reply(principal(READER), thread.id, 'Hello')).resolves.toBeDefined();
  });

  it('refuses a reply when the lock lands between the check and the write', async () => {
    const h = harness();
    const thread = await h.service.create(principal(AUTHOR), post());
    // The moderator's lock commits while this reply is past its first check:
    // only the re-read under the thread's row lock can see it.
    const lockThread = h.store.lockThread.bind(h.store);
    h.store.lockThread = async (id: string) => {
      const row = h.store.threads.get(id);
      if (row !== undefined) row.lockedAt = new Date();
      return lockThread(id);
    };

    expect(
      (await refusal(async () => h.service.reply(principal(READER), thread.id, 'Race'))).reason,
    ).toBe('locked');
    expect(h.store.replyRows.size).toBe(0);
  });
});

describe('a block', () => {
  it('hides the other person’s threads and replies in both directions, as a 404', async () => {
    const h = harness();
    const theirs = await h.service.create(principal(BLOCKED), post({ title: 'Blocked author' }));
    const mine = await h.service.create(principal(AUTHOR), post({ title: 'Open' }));
    await h.service.reply(principal(BLOCKED), mine.id, 'From the blocked account');

    const board = await h.service.board(principal(READER), { cityId: CITY });
    expect(board.items.map((t) => t.id)).toEqual([mine.id]);
    expect((await h.service.replies(principal(READER), mine.id, {})).items).toEqual([]);
    expect((await refusal(async () => h.service.get(principal(READER), theirs.id))).reason).toBe(
      'not_found',
    );
    expect(
      (await refusal(async () => h.service.reply(principal(READER), theirs.id, 'Hi'))).reason,
    ).toBe('not_found');
    // A third party still sees both.
    expect((await h.service.board(principal(AUTHOR), { cityId: CITY })).items).toHaveLength(2);
  });
});

/* ------------------------------------------------------------------ reports */

describe('a report reaches trust', () => {
  it('files a talk_post case for a thread or a reply, in the thread’s region', async () => {
    const h = harness();
    const { thread, reply } = await threadWithReply(h);

    await expect(
      h.service.report(
        principal(READER),
        { kind: 'thread', id: thread.id },
        { reason: 'spam', note: 'Advert' },
      ),
    ).resolves.toEqual({ caseId: 'case-1' });
    await h.service.report(
      principal(AUTHOR),
      { kind: 'reply', id: reply.id },
      { reason: 'harassment' },
    );

    expect(h.trust?.file).toHaveBeenNthCalledWith(
      1,
      READER,
      { entityType: 'talk_post', entityId: thread.id, reason: 'spam', note: 'Advert' },
      { region: 'GB' },
    );
    expect(h.trust?.file).toHaveBeenNthCalledWith(
      2,
      AUTHOR,
      { entityType: 'talk_post', entityId: reply.id, reason: 'harassment' },
      { region: 'GB' },
    );
  });

  it('refuses your own post, a blocked author’s, and says so when trust is not here', async () => {
    const h = harness();
    const { thread } = await threadWithReply(h);
    expect(
      (
        await refusal(async () =>
          h.service.report(
            principal(AUTHOR),
            { kind: 'thread', id: thread.id },
            { reason: 'spam' },
          ),
        )
      ).reason,
    ).toBe('own_post');
    const theirs = await h.service.create(principal(BLOCKED), post({ title: 'x' }));
    expect(
      (
        await refusal(async () =>
          h.service.report(
            principal(READER),
            { kind: 'thread', id: theirs.id },
            { reason: 'spam' },
          ),
        )
      ).reason,
    ).toBe('not_found');

    const orphan = harness({ trust: null });
    const lonely = await orphan.service.create(principal(AUTHOR), post());
    expect(
      (
        await refusal(async () =>
          orphan.service.report(
            principal(READER),
            { kind: 'thread', id: lonely.id },
            { reason: 'spam' },
          ),
        )
      ).reason,
    ).toBe('unavailable');
  });

  it('refuses to report a post that was withdrawn or removed — there is nothing left to judge', async () => {
    const h = harness();
    const { thread, reply } = await threadWithReply(h);
    await h.service.applyRemoval('reply', reply.id, MODERATOR, 'Spam');
    await h.service.delete(principal(AUTHOR), thread.id);
    for (const target of [
      { kind: 'reply' as const, id: reply.id },
      { kind: 'thread' as const, id: thread.id },
    ]) {
      const error = await refusal(async () =>
        h.service.report(principal(READER), target, { reason: 'spam' }),
      );
      expect(error.reason).toBe('gone');
    }
    expect(h.trust?.file).not.toHaveBeenCalled();
  });

  it('passes trust’s refusals on in the forum’s own terms', async () => {
    const trust = fakeTrust();
    const h = harness({ trust });
    const thread = await h.service.create(principal(AUTHOR), post());

    trust.file.mockRejectedValueOnce(
      new TrustReportRefusedError('rate_limited', 'Too many reports today.'),
    );
    expect(
      (
        await refusal(async () =>
          h.service.report(
            principal(READER),
            { kind: 'thread', id: thread.id },
            { reason: 'spam' },
          ),
        )
      ).reason,
    ).toBe('throttled');
    trust.file.mockRejectedValueOnce(
      new TrustReportRefusedError('note_required', 'Say what happened.'),
    );
    const invalid = await refusal(async () =>
      h.service.report(principal(READER), { kind: 'thread', id: thread.id }, { reason: 'other' }),
    );
    expect(invalid.details?.['fieldErrors']).toEqual([
      expect.objectContaining({ field: 'note', code: 'note_required' }),
    ]);
  });
});

/* ---------------------------------------------------------------- moderation */

describe('a removal', () => {
  it('tombstones a thread with its reason, keeps its replies, and applies once', async () => {
    const h = harness();
    const { thread, reply } = await threadWithReply(h);
    const audit = vi.fn(async () => undefined);

    expect(await h.service.applyRemoval('thread', thread.id, MODERATOR, 'Hate speech', audit)).toBe(
      true,
    );
    expect(await h.service.applyRemoval('thread', thread.id, MODERATOR, 'Hate speech', audit)).toBe(
      false,
    );
    expect(audit).toHaveBeenCalledTimes(1);

    const row = h.store.threads.get(thread.id);
    expect(row).toMatchObject({
      status: 'removed',
      title: null,
      body: null,
      removalReason: 'Hate speech',
      removedBy: MODERATOR,
    });
    expect((await h.service.replies(null, thread.id, {})).items.map((r) => r.id)).toEqual([
      reply.id,
    ]);
    expect((await h.service.get(null, thread.id)).author).toBeNull();
  });

  it('leaves the removed thread readable to a moderator, reason and all (P88f)', async () => {
    const h = harness();
    const { thread } = await threadWithReply(h);
    await h.service.applyRemoval('thread', thread.id, MODERATOR, 'Hate speech');
    const console = new AdminForumController(h.service, h.store as never, {} as never, {} as never);

    // The public read answers published threads only; the appeal needs this one.
    expect(await console.thread({ threadId: thread.id })).toMatchObject({
      id: thread.id,
      status: 'removed',
      title: null,
      removalReason: 'Hate speech',
      replyCount: 1,
    });
    await expect(console.thread({ threadId: MISSING })).rejects.toBeInstanceOf(NotFoundException);
  });

  it('answers false for an id that names nothing', async () => {
    const h = harness();
    expect(await h.service.applyRemoval('reply', MISSING, MODERATOR, 'x')).toBe(false);
    expect(await h.service.kindOf(MISSING)).toBeNull();
  });

  it('is applied from trust.action remove_content on a talk_post, of either kind', async () => {
    const h = harness();
    const { thread, reply } = await threadWithReply(h);
    const listener = new ForumEnforcementListener(h.service);

    await listener.handle(
      envelope({ action: 'remove_content', targetType: 'qa', targetId: reply.id }),
    );
    expect(h.store.replyRows.get(reply.id)?.status).toBe('published');

    await listener.handle(
      envelope({
        action: 'remove_content',
        targetType: 'talk_post',
        targetId: reply.id,
        actorId: MODERATOR,
        reason: 'Abuse',
      }),
    );
    await listener.handle(
      envelope({ action: 'remove_content', targetType: 'talk_post', targetId: thread.id }),
    );
    // A redelivery and an id that names nothing are both harmless.
    await listener.handle(
      envelope({ action: 'remove_content', targetType: 'talk_post', targetId: thread.id }),
    );
    await listener.handle(
      envelope({ action: 'remove_content', targetType: 'talk_post', targetId: MISSING }),
    );

    expect(h.store.replyRows.get(reply.id)).toMatchObject({
      status: 'removed',
      removalReason: 'Abuse',
    });
    expect(h.store.threads.get(thread.id)).toMatchObject({
      status: 'removed',
      removalReason: 'Trust & Safety decision',
      replyCount: 0,
    });
  });
});

describe('the taxonomy read', () => {
  it('counts published threads per category and city, and names what still resolves', async () => {
    const h = harness();
    await h.service.create(principal(AUTHOR), post());
    await h.service.create(principal(AUTHOR), post({ categoryId: NIGHTLIFE, cityId: OTHER_CITY }));
    // A category the taxonomy later deleted.
    h.categories.rows.splice(
      h.categories.rows.findIndex((row) => row.id === NIGHTLIFE),
      1,
    );

    const taxonomy = await h.service.taxonomy();
    expect(taxonomy.categories).toEqual(
      expect.arrayContaining([
        { id: ITALIAN, name: 'Italian', threads: 1 },
        { id: NIGHTLIFE, name: null, threads: 1 },
      ]),
    );
    expect(taxonomy.cities).toEqual(
      expect.arrayContaining([
        { id: CITY, name: 'London', threads: 1 },
        { id: OTHER_CITY, name: 'Leeds', threads: 1 },
      ]),
    );
  });
});

/* ------------------------------------------------------------- data rights */

describe('erasure and export (AUTH-6)', () => {
  it('tombstones the person’s words, keeps the threads, recounts, and forgets them as a moderator', async () => {
    const h = harness();
    const { thread } = await threadWithReply(h);
    const theirs = await h.service.create(principal(READER), post({ title: 'By the reader' }));
    await h.service.setLocked(theirs.id, READER, true);
    let contributor: DataRightsContributor | undefined;
    const registry = { register: (entry: DataRightsContributor) => (contributor = entry) };
    new ForumDataRightsContributor(registry as never, h.store as never).onModuleInit();
    expect(contributor?.name).toBe('talk_forum');

    const exported = (await contributor?.exportFor(READER)) as {
      threads: unknown[];
      replies: unknown[];
    };
    expect(exported.threads).toHaveLength(1);
    expect(exported.replies).toHaveLength(1);

    const outcome = await contributor?.erase(READER);
    expect(outcome?.retained).toMatchObject({
      forum_threads_anonymised: 1,
      forum_replies_anonymised: 1,
      forum_moderation_anonymised: 1,
    });
    expect(h.store.threads.get(thread.id)?.replyCount).toBe(0);
    expect(h.store.threads.get(theirs.id)).toMatchObject({
      authorId: null,
      status: 'deleted',
      lockedBy: null,
    });
    expect(
      [...h.store.replyRows.values()].every((row) => row.authorId === null && row.body === null),
    ).toBe(true);
    // Again: nothing left to do.
    await expect(contributor?.erase(READER)).resolves.toMatchObject({
      retained: { forum_threads_anonymised: 0, forum_replies_anonymised: 0 },
    });
  });
});
