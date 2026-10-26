/**
 * Organizer broadcasts (P88a · TASK-088a; ADR-112) — the service over fakes.
 *
 * The acceptance criterion is "audience-resolution tests; throttle test". The
 * pure throttle is property-tested in contracts; here is everything the
 * service decides around it:
 *
 * - **Audience resolution**: which audience a subject answers, a custom
 *   segment refused when it names an outsider, the sender left out of the
 *   fan-out, a fan-out that reads the audience page by page with one trigger
 *   per page and hands back the next cursor, a custom segment sliced and
 *   re-asked at send.
 * - **Fails closed**: an unregistered subject type is a 404, a source that
 *   throws propagates, a flag that cannot be read is off.
 * - **Throttle**: the fourth broadcast to one subject in a window is a 429
 *   with `scope: 'subject'` and the instant it clears; the sender limit counts
 *   across subjects; nothing is written or enqueued when refused.
 *
 * The SQL predicates ("active members only", the waitlist's live statuses) and
 * the advisory lock under real concurrency are
 * `broadcasts.integration.test.ts`'s.
 */

import {
  HttpException,
  HttpStatus,
  NotFoundException,
  ForbiddenException,
  UnprocessableEntityException,
  BadRequestException,
} from '@nestjs/common';
import type { BroadcastWindowLimit } from '@jeiger/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  BroadcastAudienceRegistry,
  PLATFORM_SENDER_NAME,
  type BroadcastAudienceSource,
  type BroadcastContact,
  type BroadcastRuleAudience,
  type BroadcastSubjectDescription,
  type BroadcastSubjectRules,
} from '../../../src/modules/notification/broadcasts/broadcast-audience.registry.js';
import {
  BroadcastRejectedError,
  translateBroadcastError,
} from '../../../src/modules/notification/broadcasts/broadcast-errors.js';
import { fanoutKey } from '../../../src/modules/notification/broadcasts/broadcast.jobs.js';
import {
  BroadcastService,
  type BroadcastActor,
} from '../../../src/modules/notification/broadcasts/broadcast.service.js';
import type {
  BroadcastRecord,
  BroadcastStore,
  NewBroadcast,
} from '../../../src/modules/notification/broadcasts/broadcast.store.js';

const GROUP = '11111111-1111-4111-8111-111111111111';
const OTHER_GROUP = '22222222-2222-4222-8222-222222222222';
const EVENT = '33333333-3333-4333-8333-333333333333';
/** An official event: its broadcasts are the platform's (P88f, PRD §12 q703). */
const OFFICIAL_EVENT = '44444444-4444-4444-8444-444444444444';
const ORGANIZER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const STRANGER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

/** Member ids that sort in a known order, the organizer among them. */
function member(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

const NOW = new Date('2026-09-24T12:00:00.000Z');
const HOUR = 3_600_000;

/* ------------------------------------------------------------------ fakes */

/** A subject's people, the way a source would read them: sorted, paged by id. */
class FakeSource implements BroadcastAudienceSource {
  readonly exportColumns = ['joined_at'];
  readonly pageCalls: { audience: BroadcastRuleAudience; cursor: string | null; limit: number }[] =
    [];
  describeThrows = false;
  /** TASK-174: a Meetup's rules, and its emailed guests on the first page. */
  rules: BroadcastSubjectRules | null = null;
  contacts: BroadcastContact[] = [];

  constructor(
    readonly subjectType: 'group' | 'event',
    private readonly subjects: Map<
      string,
      { name: string; admins: Set<string>; sentAs?: 'platform' }
    >,
    /** audience → subject → members */
    private readonly audiences: Partial<Record<BroadcastRuleAudience, Map<string, string[]>>>,
    /** subject → population (anybody a rule audience could name) */
    private readonly population: Map<string, string[]>,
  ) {}

  async describe(subjectId: string): Promise<BroadcastSubjectDescription | null> {
    if (this.describeThrows) throw new Error('group store unreachable');
    const subject = this.subjects.get(subjectId);
    if (subject === undefined) return null;
    return subject.sentAs === undefined
      ? { name: subject.name }
      : { name: subject.name, sentAs: subject.sentAs };
  }

  async mayBroadcast(userId: string, subjectId: string): Promise<boolean> {
    return this.subjects.get(subjectId)?.admins.has(userId) ?? false;
  }

  private people(subjectId: string, audience: BroadcastRuleAudience): string[] {
    const byAudience = this.audiences[audience];
    if (byAudience === undefined) throw new Error(`no "${audience}" here`);
    return [...(byAudience.get(subjectId) ?? [])].toSorted();
  }

  async count(subjectId: string, audience: BroadcastRuleAudience): Promise<number> {
    return this.people(subjectId, audience).length;
  }

  async page(
    subjectId: string,
    audience: BroadcastRuleAudience,
    cursor: string | null,
    limit: number,
  ): Promise<{ userIds: string[]; contacts?: BroadcastContact[]; nextCursor: string | null }> {
    this.pageCalls.push({ audience, cursor, limit });
    const all = this.people(subjectId, audience).filter((id) => cursor === null || id > cursor);
    const userIds = all.slice(0, limit);
    return {
      userIds,
      ...(cursor === null && this.contacts.length > 0 ? { contacts: this.contacts } : {}),
      nextCursor: userIds.length < limit ? null : (userIds.at(-1) ?? null),
    };
  }

  async subjectRules(): Promise<BroadcastSubjectRules | null> {
    return this.rules;
  }

  async among(subjectId: string, userIds: readonly string[]): Promise<ReadonlySet<string>> {
    const everyone = new Set(this.population.get(subjectId) ?? []);
    return new Set(userIds.filter((id) => everyone.has(id)));
  }

  async exportCells(
    subjectId: string,
    userIds: readonly string[],
  ): Promise<ReadonlyMap<string, readonly (string | number | null)[]>> {
    const everyone = new Set(this.population.get(subjectId) ?? []);
    return new Map(userIds.filter((id) => everyone.has(id)).map((id) => [id, ['2026-01-01']]));
  }

  /** Somebody leaves between the send and a page. */
  leave(subjectId: string, audience: BroadcastRuleAudience, userId: string): void {
    const list = this.audiences[audience]?.get(subjectId) ?? [];
    this.audiences[audience]?.set(
      subjectId,
      list.filter((id) => id !== userId),
    );
    this.population.set(
      subjectId,
      (this.population.get(subjectId) ?? []).filter((id) => id !== userId),
    );
  }
}

/** `BroadcastStore` in memory: the throttle reads and the rows the fan-out writes. */
class FakeStore {
  readonly rows: BroadcastRecord[] = [];
  readonly recipients = new Map<string, Set<string>>();
  private next = 0;

  async transaction<T>(work: (manager: never) => Promise<T>): Promise<T> {
    return work(undefined as never);
  }

  async lockForThrottle(): Promise<void> {}

  async subjectSentSince(type: string, id: string, since: Date): Promise<Date[]> {
    return this.rows
      .filter((row) => row.subjectType === type && row.subjectId === id && row.createdAt > since)
      .map((row) => row.createdAt);
  }

  async senderSentSince(senderUserId: string, since: Date): Promise<Date[]> {
    return this.rows
      .filter((row) => row.senderUserId === senderUserId && row.createdAt > since)
      .map((row) => row.createdAt);
  }

  async insert(row: NewBroadcast, createdAt: Date): Promise<BroadcastRecord> {
    this.next += 1;
    const record: BroadcastRecord = {
      ...row,
      id: `99999999-9999-4999-8999-${String(this.next).padStart(12, '0')}`,
      status: 'queued',
      pageCount: 0,
      createdAt,
      completedAt: null,
    };
    this.rows.push(record);
    return record;
  }

  async findById(id: string): Promise<BroadcastRecord | undefined> {
    return this.rows.find((row) => row.id === id);
  }

  async lockById(id: string): Promise<BroadcastRecord | undefined> {
    return this.findById(id);
  }

  async listForSubject(type: string, id: string): Promise<BroadcastRecord[]> {
    return this.rows.filter((row) => row.subjectType === type && row.subjectId === id).toReversed();
  }

  async addRecipients(id: string, userIds: readonly string[]): Promise<string[]> {
    const set = this.recipients.get(id) ?? new Set<string>();
    const added = userIds.filter((userId) => !set.has(userId));
    for (const userId of added) set.add(userId);
    this.recipients.set(id, set);
    return added;
  }

  async markPageSent(id: string, pageNo: number): Promise<void> {
    this.patch(id, (row) => ({
      ...row,
      status: row.status === 'queued' ? 'sending' : row.status,
      pageCount: Math.max(row.pageCount, pageNo + 1),
    }));
  }

  async complete(id: string, status: 'sent' | 'failed', at: Date): Promise<boolean> {
    const row = this.rows.find((candidate) => candidate.id === id);
    if (row === undefined || (row.status !== 'queued' && row.status !== 'sending')) return false;
    this.patch(id, (current) => ({ ...current, status, completedAt: at }));
    return true;
  }

  async isRecipient(id: string, userId: string): Promise<boolean> {
    return this.recipients.get(id)?.has(userId) ?? false;
  }

  async markOpened(): Promise<void> {}

  async trackingFor(rows: readonly BroadcastRecord[]): Promise<Map<string, unknown>> {
    return new Map(
      rows.map((row) => [
        row.id,
        {
          targeted: row.targetedCount,
          notified: this.recipients.get(row.id)?.size ?? 0,
          inboxDelivered: 0,
          inboxRead: 0,
          opened: 0,
        },
      ]),
    );
  }

  private patch(id: string, change: (row: BroadcastRecord) => BroadcastRecord): void {
    const index = this.rows.findIndex((row) => row.id === id);
    if (index !== -1) this.rows[index] = change(this.rows[index] as BroadcastRecord);
  }
}

/* ---------------------------------------------------------------- harness */

interface Harness {
  service: BroadcastService;
  store: FakeStore;
  groups: FakeSource;
  events: FakeSource;
  trigger: ReturnType<typeof vi.fn>;
  enqueue: ReturnType<typeof vi.fn>;
  flagOn: { value: boolean | 'throws' };
  limits: { subject: BroadcastWindowLimit; sender: BroadcastWindowLimit; pageSize: number };
  /** TASK-174: what `can()` answers for a Meetup's `event.blast`. */
  plan: { allowed: boolean };
}

const GROUP_MEMBERS = [member(1), member(2), member(3), member(4), member(5), ORGANIZER];

function harness(): Harness {
  const registry = new BroadcastAudienceRegistry();
  const groups = new FakeSource(
    'group',
    new Map([
      [GROUP, { name: 'Trail Runners', admins: new Set([ORGANIZER]) }],
      [OTHER_GROUP, { name: 'Book Club', admins: new Set([ORGANIZER]) }],
    ]),
    {
      members: new Map([
        [GROUP, [...GROUP_MEMBERS]],
        [OTHER_GROUP, [member(7)]],
      ]),
    },
    new Map([
      [GROUP, [...GROUP_MEMBERS]],
      [OTHER_GROUP, [member(7)]],
    ]),
  );
  const events = new FakeSource(
    'event',
    new Map([
      [EVENT, { name: 'Sunset 10k', admins: new Set([ORGANIZER]) }],
      [
        OFFICIAL_EVENT,
        { name: 'City Picnic', admins: new Set([ORGANIZER]), sentAs: 'platform' as const },
      ],
    ]),
    {
      attendees: new Map([
        [EVENT, [member(1), member(2), member(3)]],
        [OFFICIAL_EVENT, [member(4)]],
      ]),
      going: new Map([[EVENT, [member(1), member(2)]]]),
      maybe: new Map([[EVENT, [member(3)]]]),
      waitlist: new Map([[EVENT, [member(8), member(9)]]]),
    },
    new Map([[EVENT, [member(1), member(2), member(3), member(8), member(9)]]]),
  );
  registry.register(groups);
  registry.register(events);

  const store = new FakeStore();
  const trigger = vi.fn(async () => ({ notificationId: 'n', enqueued: 1 }));
  const enqueue = vi.fn(async () => undefined);
  const flagOn: Harness['flagOn'] = { value: true };
  const limits: Harness['limits'] = {
    subject: { max: 3, windowHours: 24 },
    sender: { max: 10, windowHours: 24 },
    pageSize: 2,
  };

  const config = {
    get: vi.fn(async (key: string) => {
      switch (key) {
        case 'broadcast.subject_limit':
          return limits.subject;
        case 'broadcast.sender_limit':
          return limits.sender;
        case 'broadcast.page_size':
          return limits.pageSize;
        case 'broadcast.title_max_length':
          return 20;
        case 'broadcast.body_max_length':
          return 100;
        default:
          throw new Error(`unexpected config key ${key}`);
      }
    }),
  };
  const flags = {
    isOn: vi.fn(async () => {
      if (flagOn.value === 'throws') throw new Error('redis down');
      return flagOn.value;
    }),
  };
  const names = {
    displayNamesOf: vi.fn(
      async (ids: readonly string[]) =>
        new Map(ids.filter((id) => id === ORGANIZER).map((id) => [id, 'Olu'])),
    ),
  };

  const plan = { allowed: true };
  const service = new BroadcastService(
    store as unknown as BroadcastStore,
    registry,
    flags as never,
    config as never,
    { trigger } as never,
    { add: enqueue } as never,
    names,
    undefined,
    {
      can: vi.fn(async () =>
        plan.allowed ? { allowed: true } : { allowed: false, reason: 'plan' },
      ),
    } as never,
  );
  return { service, store, groups, events, trigger, enqueue, flagOn, limits, plan };
}

const organizer: BroadcastActor = { userId: ORGANIZER, entitlement: { country: 'GB' } };
const stranger: BroadcastActor = { userId: STRANGER, entitlement: { country: 'GB' } };

function send(
  h: Harness,
  overrides: Partial<Parameters<BroadcastService['send']>[1]> = {},
  at: Date = NOW,
  actor: BroadcastActor = organizer,
) {
  return h.service.send(
    actor,
    {
      subjectType: 'group',
      subjectId: GROUP,
      audience: { kind: 'members' },
      title: 'Saturday run',
      body: 'We meet at the gate at nine.',
      ...overrides,
    },
    at,
  );
}

async function refusal(promise: Promise<unknown>): Promise<unknown> {
  try {
    await translateBroadcastError(async () => promise);
  } catch (error) {
    return error;
  }
  throw new Error('expected a refusal');
}

/** Run a broadcast's whole fan-out the way the processor does. */
async function drain(h: Harness, broadcastId: string): Promise<number> {
  let job: { broadcastId: string; cursor: string | null; page: number } | null = {
    broadcastId,
    cursor: null,
    page: 0,
  };
  let pages = 0;
  while (job !== null) {
    // oxlint-disable-next-line no-await-in-loop -- pages are sequential by construction
    const result = await h.service.fanOutPage(job, NOW);
    pages += 1;
    job = result.next;
  }
  return pages;
}

/* ------------------------------------------------------------------ tests */

describe('BroadcastService — the composer rules (P88d)', () => {
  it('answers the configured lengths and windows, with the flag as `open`', async () => {
    const h = harness();
    expect(await h.service.rules(stranger)).toEqual({
      open: true,
      titleMaxLength: 20,
      bodyMaxLength: 100,
      subjectLimit: { max: 3, windowHours: 24 },
      senderLimit: { max: 10, windowHours: 24 },
    });
  });

  it('reads as closed — rather than refusing — when the flag is off or unreadable', async () => {
    const h = harness();
    h.flagOn.value = false;
    expect((await h.service.rules(organizer)).open).toBe(false);
    h.flagOn.value = 'throws';
    expect((await h.service.rules(organizer)).open).toBe(false);
  });
});

describe('BroadcastService — audience resolution', () => {
  let h: Harness;
  beforeEach(() => {
    h = harness();
  });

  it('previews each audience an event answers', async () => {
    const counts = await Promise.all(
      (['attendees', 'going', 'maybe', 'waitlist'] as const).map(async (audience) =>
        h.service.preview(organizer, 'event', EVENT, audience),
      ),
    );
    expect(counts.map((preview) => [preview.audience, preview.count])).toEqual([
      ['attendees', 3],
      ['going', 2],
      ['maybe', 1],
      ['waitlist', 2],
    ]);
  });

  it('refuses an audience the subject does not answer, before asking anybody', async () => {
    expect(await refusal(h.service.preview(organizer, 'group', GROUP, 'going'))).toBeInstanceOf(
      BadRequestException,
    );
    expect(await refusal(send(h, { subjectType: 'event', subjectId: EVENT }))).toBeInstanceOf(
      BadRequestException,
    );
    expect(await refusal(h.service.preview(organizer, 'group', GROUP, 'custom'))).toBeInstanceOf(
      BadRequestException,
    );
  });

  it('fans out page by page, one trigger per page, and leaves the sender out', async () => {
    const sent = await send(h);
    expect(sent.status).toBe('queued');
    expect(sent.tracking.targeted).toBe(GROUP_MEMBERS.length);
    // The first page is enqueued after the row is written, keyed on its number.
    expect(h.enqueue).toHaveBeenCalledWith(
      'broadcast',
      'broadcast-fanout',
      { broadcastId: sent.id, cursor: null, page: 0 },
      { idempotencyKey: fanoutKey(sent.id, 0) },
    );

    const pages = await drain(h, sent.id);
    // Six members in pages of two: three full pages, then an empty one that
    // proves the audience is exhausted.
    expect(pages).toBe(4);
    const addressed = h.trigger.mock.calls.flatMap(([trigger]) =>
      (trigger as { recipients: { userId: string }[] }).recipients.map((r) => r.userId),
    );
    expect(addressed.toSorted()).toEqual(GROUP_MEMBERS.filter((id) => id !== ORGANIZER).toSorted());
    for (const [index, [trigger]] of h.trigger.mock.calls.entries()) {
      expect(trigger).toMatchObject({
        templateKey: 'events.organizer_broadcast',
        idempotencyKey: fanoutKey(sent.id, index),
        variables: {
          senderName: 'Olu',
          subjectName: 'Trail Runners',
          title: 'Saturday run',
          broadcastId: sent.id,
        },
      });
    }
    expect(h.store.rows[0]?.status).toBe('sent');
    expect(h.groups.pageCalls.map((call) => call.cursor)).toEqual([
      null,
      member(2),
      member(4),
      ORGANIZER,
    ]);
  });

  it('sends an official event’s broadcast under the platform’s name, never the staff member’s', async () => {
    const sent = await send(h, {
      subjectType: 'event',
      subjectId: OFFICIAL_EVENT,
      audience: { kind: 'attendees' },
    });
    // Frozen on the row at send, like every other name, so the recipient's
    // page and the push say the same thing. The team's own campaign list still
    // carries `senderUserId`: which colleague sent it is the team's to know.
    expect(h.store.rows[0]?.senderName).toBe(PLATFORM_SENDER_NAME);
    expect(sent.senderUserId).toBe(ORGANIZER);
    await drain(h, sent.id);
    expect(h.trigger).toHaveBeenCalledWith(
      expect.objectContaining({
        variables: expect.objectContaining({ senderName: PLATFORM_SENDER_NAME }),
      }),
    );
    // An ordinary event's broadcast still names the organizer.
    await send(h, { subjectType: 'event', subjectId: EVENT, audience: { kind: 'attendees' } });
    expect(h.store.rows[1]?.senderName).toBe('Olu');
  });

  it('reads the audience as it is when each page runs', async () => {
    const sent = await send(h);
    h.groups.leave(GROUP, 'members', member(5));
    await drain(h, sent.id);
    expect(h.store.recipients.get(sent.id)?.has(member(5))).toBe(false);
  });

  it('is harmless when a page is delivered twice', async () => {
    const sent = await send(h);
    const first = await h.service.fanOutPage({ broadcastId: sent.id, cursor: null, page: 0 }, NOW);
    await h.service.fanOutPage({ broadcastId: sent.id, cursor: null, page: 0 }, NOW);
    expect(first.addressed).toBe(2);
    expect(h.store.recipients.get(sent.id)?.size).toBe(2);
    // Both triggers carry the same key, which the queue collapses into one job.
    expect(
      new Set(
        h.trigger.mock.calls.map(
          ([trigger]) => (trigger as { idempotencyKey: string }).idempotencyKey,
        ),
      ).size,
    ).toBe(1);
  });

  it('does nothing for a broadcast already finished', async () => {
    const sent = await send(h);
    await h.service.markFailed(sent.id, NOW);
    expect(
      await h.service.fanOutPage({ broadcastId: sent.id, cursor: null, page: 0 }, NOW),
    ).toEqual({
      addressed: 0,
      next: null,
    });
    expect(h.trigger).not.toHaveBeenCalled();
  });

  it('sends an event broadcast to the waitlist only', async () => {
    const sent = await send(h, {
      subjectType: 'event',
      subjectId: EVENT,
      audience: { kind: 'waitlist' },
    });
    await drain(h, sent.id);
    expect([...(h.store.recipients.get(sent.id) ?? [])].toSorted()).toEqual([member(8), member(9)]);
  });

  describe('a custom segment', () => {
    it('reaches exactly the people picked, minus the sender', async () => {
      const picked = [member(3), member(1), ORGANIZER, member(3)];
      const sent = await send(h, { audience: { kind: 'custom', userIds: picked } });
      expect(sent.tracking.targeted).toBe(2);
      expect(h.store.rows[0]?.customUserIds).toEqual([member(1), member(3), ORGANIZER]);
      await drain(h, sent.id);
      expect([...(h.store.recipients.get(sent.id) ?? [])].toSorted()).toEqual([
        member(1),
        member(3),
      ]);
    });

    it('refuses somebody outside the subject, as a field error', async () => {
      const error = await refusal(
        send(h, { audience: { kind: 'custom', userIds: [member(1), STRANGER] } }),
      );
      expect(error).toBeInstanceOf(UnprocessableEntityException);
      expect((error as UnprocessableEntityException).getResponse()).toMatchObject({
        reason: 'invalid',
        fieldErrors: [{ field: 'audience.userIds', code: 'not_in_audience' }],
      });
      expect(h.store.rows).toHaveLength(0);
    });

    it('draws from the waitlist as well as the attendee list of an event', async () => {
      const sent = await send(h, {
        subjectType: 'event',
        subjectId: EVENT,
        audience: { kind: 'custom', userIds: [member(2), member(9)] },
      });
      await drain(h, sent.id);
      expect([...(h.store.recipients.get(sent.id) ?? [])].toSorted()).toEqual([
        member(2),
        member(9),
      ]);
    });

    it('pages a long segment and skips somebody who left after the send', async () => {
      const picked = [member(1), member(2), member(3), member(4), member(5)];
      const sent = await send(h, { audience: { kind: 'custom', userIds: picked } });
      h.groups.leave(GROUP, 'members', member(4));
      const pages = await drain(h, sent.id);
      expect(pages).toBe(3);
      expect([...(h.store.recipients.get(sent.id) ?? [])].toSorted()).toEqual([
        member(1),
        member(2),
        member(3),
        member(5),
      ]);
    });
  });

  it('refuses an audience with nobody in it', async () => {
    const error = await refusal(
      send(h, { subjectId: OTHER_GROUP, audience: { kind: 'custom', userIds: [ORGANIZER] } }),
    );
    // The organizer is not in the Book Club's population.
    expect((error as HttpException).getResponse()).toMatchObject({ reason: 'invalid' });
    h.groups.leave(OTHER_GROUP, 'members', member(7));
    expect(
      ((await refusal(send(h, { subjectId: OTHER_GROUP }))) as HttpException).getResponse(),
    ).toMatchObject({ reason: 'empty_audience' });
  });

  it('refuses copy past its configured limits, field by field', async () => {
    const error = await refusal(send(h, { title: '   ', body: 'x'.repeat(101) }));
    expect((error as HttpException).getResponse()).toMatchObject({
      reason: 'invalid',
      fieldErrors: [
        { field: 'title', code: 'required' },
        { field: 'body', code: 'too_long' },
      ],
    });
  });
});

describe('BroadcastService — who may, and failing closed', () => {
  let h: Harness;
  beforeEach(() => {
    h = harness();
  });

  it('refuses with reason flag when organizer_broadcasts is off, or unreadable', async () => {
    h.flagOn.value = false;
    const off = await refusal(send(h));
    expect(off).toBeInstanceOf(ForbiddenException);
    expect((off as ForbiddenException).getResponse()).toMatchObject({ reason: 'flag' });
    h.flagOn.value = 'throws';
    expect(((await refusal(send(h))) as HttpException).getResponse()).toMatchObject({
      reason: 'flag',
    });
    expect(h.store.rows).toHaveLength(0);
  });

  it('never asks the flag on a campaign history or a recipient’s read', async () => {
    const sent = await send(h);
    await drain(h, sent.id);
    h.flagOn.value = false;
    expect((await h.service.list(organizer, 'group', GROUP)).items).toHaveLength(1);
    expect(
      (await h.service.received({ userId: member(1), entitlement: {} }, sent.id, NOW)).title,
    ).toBe('Saturday run');
  });

  it('refuses somebody the owner’s rule does not admit', async () => {
    const error = await refusal(send(h, {}, NOW, stranger));
    expect((error as ForbiddenException).getResponse()).toMatchObject({ reason: 'not_permitted' });
  });

  it('answers 404 for an unknown subject and for an unregistered subject type', async () => {
    expect(
      await refusal(send(h, { subjectId: '44444444-4444-4444-8444-444444444444' })),
    ).toBeInstanceOf(NotFoundException);
    const bare = new BroadcastService(
      new FakeStore() as unknown as BroadcastStore,
      new BroadcastAudienceRegistry(),
      { isOn: async () => true } as never,
      { get: async () => 1 } as never,
      { trigger: vi.fn() } as never,
      { add: vi.fn() } as never,
    );
    expect(await refusal(bare.preview(organizer, 'group', GROUP, 'members'))).toBeInstanceOf(
      NotFoundException,
    );
  });

  it('lets a source that throws propagate rather than guessing an audience', async () => {
    h.groups.describeThrows = true;
    await expect(send(h)).rejects.toThrow('group store unreachable');
    expect(h.store.rows).toHaveLength(0);
  });

  it('shows a campaign to its sender and its subject’s admins, and to nobody else', async () => {
    const sent = await send(h);
    expect((await h.service.detail(organizer, sent.id)).id).toBe(sent.id);
    expect(await refusal(h.service.detail(stranger, sent.id))).toBeInstanceOf(NotFoundException);
  });

  it('opens a broadcast only for somebody it was sent to', async () => {
    const sent = await send(h);
    await drain(h, sent.id);
    expect(
      await refusal(h.service.received({ userId: STRANGER, entitlement: {} }, sent.id, NOW)),
    ).toBeInstanceOf(NotFoundException);
    // The sender was left out of the fan-out, so their own message is not "received".
    expect(await refusal(h.service.received(organizer, sent.id, NOW))).toBeInstanceOf(
      NotFoundException,
    );
  });
});

describe('BroadcastService — throttle', () => {
  let h: Harness;
  beforeEach(() => {
    h = harness();
  });

  it('refuses the fourth broadcast to one subject in 24 hours, with when it clears', async () => {
    for (const hoursAgo of [5, 3, 1]) {
      // oxlint-disable-next-line no-await-in-loop -- each send counts against the next
      await send(h, {}, new Date(NOW.getTime() - hoursAgo * HOUR));
    }
    const error = await refusal(send(h));
    expect(error).toBeInstanceOf(HttpException);
    expect((error as HttpException).getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
    expect((error as HttpException).getResponse()).toMatchObject({
      reason: 'throttled',
      scope: 'subject',
      max: 3,
      windowHours: 24,
      // The oldest of the three, five hours ago, leaves the window in 19 hours.
      resetsAt: new Date(NOW.getTime() + 19 * HOUR).toISOString(),
    });
    expect(h.store.rows).toHaveLength(3);
    expect(h.enqueue).toHaveBeenCalledTimes(3);
  });

  it('lets the subject send again once the oldest leaves the window', async () => {
    for (const hoursAgo of [25, 3, 1]) {
      // oxlint-disable-next-line no-await-in-loop -- each send counts against the next
      await send(h, {}, new Date(NOW.getTime() - hoursAgo * HOUR));
    }
    await expect(send(h)).resolves.toMatchObject({ status: 'queued' });
  });

  it('counts the sender across every subject they address', async () => {
    h.limits.sender = { max: 2, windowHours: 24 };
    await send(h, {}, new Date(NOW.getTime() - 2 * HOUR));
    await send(h, { subjectId: OTHER_GROUP }, new Date(NOW.getTime() - HOUR));
    const error = await refusal(
      send(h, { subjectType: 'event', subjectId: EVENT, audience: { kind: 'going' } }),
    );
    expect((error as HttpException).getResponse()).toMatchObject({
      reason: 'throttled',
      scope: 'sender',
    });
  });

  it('checks the subject before the sender, so the organizer is told the narrower limit', async () => {
    h.limits.subject = { max: 1, windowHours: 24 };
    h.limits.sender = { max: 1, windowHours: 24 };
    await send(h, {}, new Date(NOW.getTime() - HOUR));
    expect(((await refusal(send(h))) as HttpException).getResponse()).toMatchObject({
      scope: 'subject',
    });
  });

  it('is a structured refusal the controller translates, not a leak of the service error', async () => {
    h.limits.subject = { max: 1, windowHours: 24 };
    await send(h, {}, new Date(NOW.getTime() - HOUR));
    await expect(send(h)).rejects.toBeInstanceOf(BroadcastRejectedError);
  });
});

describe('BroadcastService — export', () => {
  it('writes every member of the audience with the owner’s columns, and no address', async () => {
    const h = harness();
    const file = await h.service.export(organizer, 'group', GROUP, 'members');
    const lines = file.csv.trimEnd().split('\r\n');
    expect(lines[0]).toBe('"user_id","display_name","joined_at"');
    expect(lines).toHaveLength(GROUP_MEMBERS.length + 1);
    expect(lines.find((line) => line.startsWith(`"${ORGANIZER}"`))).toBe(
      `"${ORGANIZER}","Olu","2026-01-01"`,
    );
    expect(file.csv).not.toMatch(/@|email|phone/iu);
    expect(file.filename).toBe(`group-${GROUP}-members.csv`);
  });

  it('is behind the flag and the owner’s rule', async () => {
    const h = harness();
    expect(await refusal(h.service.export(stranger, 'group', GROUP, 'members'))).toBeInstanceOf(
      ForbiddenException,
    );
    h.flagOn.value = false;
    expect(
      (
        (await refusal(h.service.export(organizer, 'group', GROUP, 'members'))) as HttpException
      ).getResponse(),
    ).toMatchObject({ reason: 'flag' });
  });
});

describe('BroadcastService — the edges', () => {
  let h: Harness;
  beforeEach(() => {
    h = harness();
  });

  it('asks the flag with every fact the actor carries, and reads config with no region when there is none', async () => {
    const flags = { isOn: vi.fn(async () => true) };
    const configGets: unknown[] = [];
    const registry = new BroadcastAudienceRegistry();
    registry.register(h.groups);
    const service = new BroadcastService(
      h.store as unknown as BroadcastStore,
      registry,
      flags as never,
      {
        get: async (key: string, context?: unknown) => {
          configGets.push(context);
          if (key.endsWith('_limit')) return { max: 5, windowHours: 24 };
          return key === 'broadcast.page_size' ? 2 : 200;
        },
      } as never,
      { trigger: vi.fn(async () => ({ notificationId: 'n', enqueued: 1 })) } as never,
      { add: vi.fn(async () => undefined) } as never,
    );
    const actor: BroadcastActor = {
      userId: ORGANIZER,
      entitlement: { audience: 'consumer', city: 'Leeds' },
    };
    const sent = await service.send(
      actor,
      {
        subjectType: 'group',
        subjectId: GROUP,
        audience: { kind: 'members' },
        title: 'Hi',
        body: 'Hello',
      },
      NOW,
    );
    expect(flags.isOn).toHaveBeenCalledWith('organizer_broadcasts', {
      userId: ORGANIZER,
      userType: 'consumer',
      city: 'Leeds',
    });
    expect(configGets[0]).toEqual({});
    // No name lookup is installed: the sender is named generically.
    expect(h.store.rows[0]?.senderName).toBe('An organizer');
    expect(sent.id).toBe(h.store.rows[0]?.id);
    // No names either for the export.
    const file = await service.export(actor, 'group', GROUP, 'members');
    const line = file.csv.split('\r\n').find((entry) => entry.startsWith(`"${ORGANIZER}"`));
    expect(line).toContain('2026-01-01');
    expect(line).not.toContain('Olu');
  });

  it('names the sender generically when the name lookup fails', async () => {
    const registry = new BroadcastAudienceRegistry();
    registry.register(h.groups);
    const service = new BroadcastService(
      h.store as unknown as BroadcastStore,
      registry,
      { isOn: async () => true } as never,
      {
        get: async (key: string) =>
          key.endsWith('_limit') ? { max: 5, windowHours: 24 } : key.endsWith('size') ? 2 : 200,
      } as never,
      { trigger: vi.fn(async () => ({ notificationId: 'n', enqueued: 1 })) } as never,
      { add: vi.fn(async () => undefined) } as never,
      {
        displayNamesOf: async () => {
          throw new Error('profile down');
        },
      },
    );
    await service.send(
      organizer,
      {
        subjectType: 'group',
        subjectId: GROUP,
        audience: { kind: 'members' },
        title: 'Hi',
        body: 'Hello',
      },
      NOW,
    );
    expect(h.store.rows[0]?.senderName).toBe('An organizer');
  });

  it('refuses a title that is too long and a body that is empty', async () => {
    const error = await refusal(send(h, { title: 'x'.repeat(21), body: '  ' }));
    expect((error as HttpException).getResponse()).toMatchObject({
      fieldErrors: [
        { field: 'title', code: 'too_long' },
        { field: 'body', code: 'required' },
      ],
    });
  });

  it('refuses a custom segment that is too long, counting several outsiders', async () => {
    const picked = Array.from({ length: 501 }, (_, n) => member(1000 + n));
    const error = await refusal(send(h, { audience: { kind: 'custom', userIds: picked } }));
    const response = (error as HttpException).getResponse() as {
      fieldErrors: { code: string; message: string }[];
    };
    expect(response.fieldErrors.map((entry) => entry.code)).toEqual([
      'too_many',
      'not_in_audience',
    ]);
    expect(response.fieldErrors[1]?.message).toBe(
      '501 of the people picked are no longer part of this audience.',
    );
  });

  it('answers 404 for a campaign that does not exist', async () => {
    const error = await refusal(h.service.detail(organizer, 'missing'));
    expect(error).toBeInstanceOf(NotFoundException);
  });

  it('hides a campaign about a subject type no source is registered for', async () => {
    const sent = await send(h);
    const row = h.store.rows[0] as BroadcastRecord;
    h.store.rows[0] = { ...row, subjectType: 'business' as never };
    await expect(refusal(h.service.detail(stranger, sent.id))).resolves.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('still opens a message whose open could not be stamped', async () => {
    const sent = await send(h);
    await drain(h, sent.id);
    h.store.markOpened = async () => {
      throw 'stamp failed';
    };
    const opened = await h.service.received({ userId: member(1), entitlement: {} }, sent.id, NOW);
    expect(opened.title).toBe('Saturday run');
  });

  it('resolves the flag off when it throws something other than an Error', async () => {
    const registry = new BroadcastAudienceRegistry();
    registry.register(h.groups);
    const service = new BroadcastService(
      h.store as unknown as BroadcastStore,
      registry,
      { isOn: () => Promise.reject('plain') } as never,
      { get: async () => 1 } as never,
      { trigger: vi.fn() } as never,
      { add: vi.fn() } as never,
    );
    const error = await refusal(service.export(organizer, 'group', GROUP, 'members'));
    expect((error as HttpException).getResponse()).toMatchObject({ reason: 'flag' });
  });

  it('refuses an export past its row ceiling', async () => {
    const many = Array.from({ length: 50_001 }, (_, n) => member(10_000 + n));
    const big = new FakeSource(
      'group',
      new Map([[GROUP, { name: 'Huge', admins: new Set([ORGANIZER]) }]]),
      { members: new Map([[GROUP, many]]) },
      new Map([[GROUP, many]]),
    );
    const registry = new BroadcastAudienceRegistry();
    registry.register(big);
    const service = new BroadcastService(
      h.store as unknown as BroadcastStore,
      registry,
      { isOn: async () => true } as never,
      { get: async () => 1 } as never,
      { trigger: vi.fn() } as never,
      { add: vi.fn() } as never,
    );
    const error = await refusal(service.export(organizer, 'group', GROUP, 'members'));
    expect(error).toBeInstanceOf(UnprocessableEntityException);
    expect((error as HttpException).getResponse()).toMatchObject({
      reason: 'export_too_large',
      max: 50_000,
    });
  });

  it('leaves out somebody who left between the page and the cells', async () => {
    // In the audience list, no longer in the population the cells are read from.
    const partial = new FakeSource(
      'group',
      new Map([[GROUP, { name: 'Runners', admins: new Set([ORGANIZER]) }]]),
      { members: new Map([[GROUP, [member(1), member(2)]]]) },
      new Map([[GROUP, [member(1)]]]),
    );
    const registry = new BroadcastAudienceRegistry();
    registry.register(partial);
    const service = new BroadcastService(
      h.store as unknown as BroadcastStore,
      registry,
      { isOn: async () => true } as never,
      { get: async () => 1 } as never,
      { trigger: vi.fn() } as never,
      { add: vi.fn() } as never,
    );
    const file = await service.export(organizer, 'group', GROUP, 'members');
    expect(file.csv).toContain(member(1));
    expect(file.csv).not.toContain(member(2));
  });

  it('does nothing when the broadcast finished between the read and the lock', async () => {
    const sent = await send(h);
    const original = h.store.lockById.bind(h.store);
    h.store.lockById = async (id: string) => {
      const row = await original(id);
      return row === undefined ? undefined : { ...row, status: 'sent' };
    };
    expect(
      await h.service.fanOutPage({ broadcastId: sent.id, cursor: null, page: 0 }, NOW),
    ).toEqual({ addressed: 0, next: null });
    expect(h.trigger).not.toHaveBeenCalled();
    h.store.lockById = async () => undefined;
    expect(
      await h.service.fanOutPage({ broadcastId: sent.id, cursor: null, page: 0 }, NOW),
    ).toEqual({ addressed: 0, next: null });
  });

  it('ends a custom segment whose cursor is past its last person', async () => {
    const sent = await send(h, { audience: { kind: 'custom', userIds: [member(1)] } });
    const result = await h.service.fanOutPage(
      { broadcastId: sent.id, cursor: member(999), page: 1 },
      NOW,
    );
    expect(result).toEqual({ addressed: 0, next: null });
  });

  it('answers zero figures for a campaign the tracking read did not cover', async () => {
    await send(h);
    h.store.trackingFor = async () => new Map();
    const list = await h.service.list(organizer, 'group', GROUP);
    expect(list.items[0]?.tracking).toMatchObject({ notified: 0, opened: 0 });
  });
});

/* ------------------------------------------------- TASK-174 · Meetup blasts */

function rules(overrides: Partial<BroadcastSubjectRules> = {}): BroadcastSubjectRules {
  return {
    capability: 'event.blast',
    maxEver: 2,
    unanswered: { count: 0, max: 100 },
    ...overrides,
  };
}

describe('a Meetup’s blasts (TASK-174 · NOT-4, q1281)', () => {
  let h: Harness;
  const meetup = {
    subjectType: 'event' as const,
    subjectId: EVENT,
    audience: { kind: 'going' as const },
  };

  beforeEach(() => {
    h = harness();
    h.limits.subject = { max: 50, windowHours: 24 };
  });

  it('reaches emailed guests by email with the bare event link, beside the accounts', async () => {
    h.events.rules = rules();
    h.events.contacts = [
      {
        key: 'g1',
        email: 'vee@example.com',
        displayName: 'Vee',
        link: 'https://jeiger.com/events/' + EVENT,
      },
    ];
    const sent = await send(h, meetup);
    await drain(h, sent.id);
    const contact = h.trigger.mock.calls
      .map(
        ([trigger]) =>
          trigger as {
            templateKey: string;
            recipients: unknown[];
            variables: Record<string, string>;
          },
      )
      .find((trigger) => trigger.templateKey === 'events.broadcast_contact');
    expect(contact?.recipients).toEqual([{ email: 'vee@example.com', displayName: 'Vee' }]);
    expect(contact?.variables.link).toBe('https://jeiger.com/events/' + EVENT);
    expect(contact?.variables.link).not.toContain('?');
    // Accounts still get the ordinary broadcast.
    expect(
      h.trigger.mock.calls.some(
        ([trigger]) =>
          (trigger as { templateKey: string }).templateKey === 'events.organizer_broadcast',
      ),
    ).toBe(true);
  });

  it('stops at the lifetime cap, whatever the window', async () => {
    h.events.rules = rules({ maxEver: 2 });
    await send(h, meetup, NOW);
    await send(h, meetup, new Date(NOW.getTime() + 1_000));
    const third = await refusal(send(h, meetup, new Date(NOW.getTime() + 2_000)));
    expect(third).toBeInstanceOf(HttpException);
    expect((third as HttpException).getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
    expect((third as HttpException).getResponse()).toMatchObject({ reason: 'blast_limit', max: 2 });
  });

  it('refuses while too many invitees have not answered, naming both numbers', async () => {
    h.events.rules = rules({ unanswered: { count: 101, max: 100 } });
    const refused = await refusal(send(h, meetup));
    expect(refused).toBeInstanceOf(UnprocessableEntityException);
    expect((refused as UnprocessableEntityException).getResponse()).toMatchObject({
      reason: 'too_many_unanswered',
      count: 101,
      max: 100,
    });
    expect(h.store.rows).toHaveLength(0);
  });

  it('asks the plan for event.blast, and sends nothing without it', async () => {
    h.events.rules = rules();
    h.plan.allowed = false;
    const refused = await refusal(send(h, meetup));
    expect(refused).toBeInstanceOf(ForbiddenException);
    expect((refused as ForbiddenException).getResponse()).toMatchObject({
      reason: 'capability',
      key: 'event.blast',
    });
    expect(h.store.rows).toHaveLength(0);
  });

  it('leaves every other subject to the throttles alone', async () => {
    h.events.rules = null;
    h.plan.allowed = false;
    await send(h, meetup);
    expect(h.store.rows).toHaveLength(1);
  });
});
