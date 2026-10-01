/**
 * Saved segments and campaigns (P100e · TASK-100e; ADR-140) — the registry,
 * `SegmentService` and a campaign through `BroadcastService`, over fakes.
 *
 * The acceptance criterion is "segment resolution (each rule and their
 * conjunction against fixtures; a segment over a network resolves across its
 * groups once)". Each rule's SQL and the network's once-each are proved against
 * PostgreSQL in `segments.integration.test.ts`; here is everything decided
 * around them:
 *
 * - **Conjunction**: the registry intersects, asks each rule only about the
 *   survivors of the one before, and stops when nobody is left.
 * - **Fails closed**: a rule nothing answers throws at resolution and is a
 *   field problem at save; a duplicate registration replaces, never crashes.
 * - **Who and what**: the flag, the owner's `mayBroadcast`, a subject that
 *   cannot hold segments, the vocabulary's and the owner's own problems bound
 *   to their rule, the per-subject cap, a taken name.
 * - **A campaign**: counted at send, its rules frozen on the row, each fan-out
 *   page the subject's members narrowed by those rules — so an edit after the
 *   send changes nothing already in flight — and the sender left out.
 */

import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { AdminSegmentListSchema, type SegmentRule, type SegmentRuleKind } from '@jeiger/contracts';
import { describe, expect, it, vi } from 'vitest';

import {
  BroadcastAudienceRegistry,
  type BroadcastAudienceSource,
} from '../../../src/modules/notification/broadcasts/broadcast-audience.registry.js';
import {
  BroadcastRejectedError,
  translateBroadcastError,
} from '../../../src/modules/notification/broadcasts/broadcast-errors.js';
import {
  BroadcastService,
  type BroadcastActor,
} from '../../../src/modules/notification/broadcasts/broadcast.service.js';
import type {
  BroadcastRecord,
  BroadcastStore,
  NewBroadcast,
} from '../../../src/modules/notification/broadcasts/broadcast.store.js';
import {
  SegmentRuleRegistry,
  UnknownSegmentRuleError,
  type SegmentRuleResolver,
  type SegmentScope,
} from '../../../src/modules/notification/broadcasts/segments/segment-rule.registry.js';
import { SegmentService } from '../../../src/modules/notification/broadcasts/segments/segment.service.js';
import {
  SegmentNameTakenError,
  type SegmentRecord,
  type SegmentStore,
} from '../../../src/modules/notification/broadcasts/segments/segment.store.js';

const GROUP = '11111111-1111-4111-8111-111111111111';
const NETWORK = '22222222-2222-4222-8222-222222222222';
const EVENT = '33333333-3333-4333-8333-333333333333';
const NETWORK_GROUP_A = '44444444-4444-4444-8444-444444444444';
const NETWORK_GROUP_B = '55555555-5555-4555-8555-555555555555';
const ORGANIZER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const STRANGER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const NOW = new Date('2026-10-01T12:00:00.000Z');

function member(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

const actor = (userId = ORGANIZER): BroadcastActor => ({ userId, entitlement: {} });

async function refusal(work: () => Promise<unknown>): Promise<unknown> {
  try {
    await translateBroadcastError(work);
  } catch (error) {
    return error;
  }
  throw new Error('expected a refusal');
}

function bodyOf(error: unknown): Record<string, unknown> {
  return (error as { getResponse(): Record<string, unknown> }).getResponse();
}

/* ------------------------------------------------------------------ fakes */

/** A group or a network: its members, sorted and paged by id, and its scope. */
function source(
  subjectType: 'group' | 'network' | 'event',
  subjectId: string,
  members: string[],
  scope: readonly string[] | undefined,
): BroadcastAudienceSource & { pages: number } {
  const sorted = [...members].toSorted();
  const fake = {
    subjectType,
    exportColumns: [],
    pages: 0,
    describe: async (id: string) => (id === subjectId ? { name: 'Subject' } : null),
    mayBroadcast: async (userId: string) => userId === ORGANIZER,
    count: async () => sorted.length,
    page: async (_id: string, _audience: string, cursor: string | null, limit: number) => {
      fake.pages += 1;
      const userIds = sorted.filter((id) => cursor === null || id > cursor).slice(0, limit);
      return { userIds, nextCursor: userIds.length < limit ? null : (userIds.at(-1) ?? null) };
    },
    among: async (_id: string, userIds: readonly string[]) =>
      new Set(userIds.filter((id) => sorted.includes(id))),
    exportCells: async () => new Map(),
    ...(scope === undefined ? {} : { segmentScope: async () => scope }),
  };
  return fake;
}

/** A rule answered from a fixed set, recording what it was asked. */
class SetResolver implements SegmentRuleResolver {
  readonly asked: { kind: SegmentRuleKind; userIds: string[]; scope: SegmentScope }[] = [];
  problems: Partial<Record<SegmentRuleKind, { field: string; code: string; message: string }[]>> =
    {};

  constructor(
    readonly kinds: readonly SegmentRuleKind[],
    readonly matches: Partial<Record<SegmentRuleKind, Set<string>>>,
  ) {}

  async validate(_scope: SegmentScope, rule: SegmentRule) {
    return this.problems[rule.kind] ?? [];
  }

  async filter(scope: SegmentScope, rule: SegmentRule, userIds: readonly string[]) {
    this.asked.push({ kind: rule.kind, userIds: [...userIds], scope });
    const set = this.matches[rule.kind] ?? new Set<string>();
    return new Set(userIds.filter((id) => set.has(id)));
  }
}

class FakeSegmentStore {
  readonly rows: SegmentRecord[] = [];
  private next = 0;

  async transaction<T>(work: (manager: never) => Promise<T>): Promise<T> {
    return work(undefined as never);
  }
  async lockSubject(): Promise<void> {}
  async countForSubject(type: string, id: string): Promise<number> {
    return this.rows.filter((row) => row.subjectType === type && row.subjectId === id).length;
  }
  async insert(
    row: Pick<SegmentRecord, 'subjectType' | 'subjectId' | 'name' | 'rules' | 'createdBy'>,
    at: Date,
  ): Promise<SegmentRecord> {
    if (
      this.rows.some(
        (other) =>
          other.subjectId === row.subjectId && other.name.toLowerCase() === row.name.toLowerCase(),
      )
    ) {
      throw new SegmentNameTakenError();
    }
    this.next += 1;
    const record: SegmentRecord = {
      ...row,
      id: `99999999-9999-4999-8999-${String(this.next).padStart(12, '0')}`,
      updatedBy: row.createdBy,
      createdAt: at,
      updatedAt: at,
    };
    this.rows.push(record);
    return record;
  }
  async findById(id: string): Promise<SegmentRecord | undefined> {
    return this.rows.find((row) => row.id === id);
  }
  /** `listAll`'s contract: newest first, filtered, a keyset after the cursor, one extra row. */
  async listAll(filter: {
    subjectType: string | undefined;
    subjectId: string | undefined;
    after: { createdAt: Date; id: string } | null;
    limit: number;
  }): Promise<{ rows: SegmentRecord[]; more: boolean }> {
    const after = filter.after;
    const sorted = this.rows
      .filter((row) => filter.subjectType === undefined || row.subjectType === filter.subjectType)
      .filter((row) => filter.subjectId === undefined || row.subjectId === filter.subjectId)
      .toSorted((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id))
      .filter(
        (row) =>
          after === null ||
          row.createdAt.getTime() < after.createdAt.getTime() ||
          (row.createdAt.getTime() === after.createdAt.getTime() && row.id < after.id),
      );
    return { rows: sorted.slice(0, filter.limit), more: sorted.length > filter.limit };
  }
  async listForSubject(type: string, id: string): Promise<SegmentRecord[]> {
    return this.rows.filter((row) => row.subjectType === type && row.subjectId === id);
  }
  async update(
    id: string,
    change: { name?: string; rules?: readonly SegmentRule[]; updatedBy: string },
    at: Date,
  ): Promise<SegmentRecord | undefined> {
    const index = this.rows.findIndex((row) => row.id === id);
    if (index === -1) return undefined;
    const row = this.rows[index] as SegmentRecord;
    const updated: SegmentRecord = {
      ...row,
      ...(change.name === undefined ? {} : { name: change.name }),
      ...(change.rules === undefined ? {} : { rules: change.rules }),
      updatedBy: change.updatedBy,
      updatedAt: at,
    };
    this.rows[index] = updated;
    return updated;
  }
  async delete(id: string): Promise<boolean> {
    const index = this.rows.findIndex((row) => row.id === id);
    if (index === -1) return false;
    this.rows.splice(index, 1);
    return true;
  }
}

/** Just enough of `BroadcastStore` for one send and its fan-out. */
class FakeBroadcastStore {
  readonly rows: BroadcastRecord[] = [];
  readonly recipients: string[][] = [];

  async transaction<T>(work: (manager: never) => Promise<T>): Promise<T> {
    return work(undefined as never);
  }
  async lockForThrottle(): Promise<void> {}
  async subjectSentSince(): Promise<Date[]> {
    return [];
  }
  async senderSentSince(): Promise<Date[]> {
    return [];
  }
  async insert(row: NewBroadcast, createdAt: Date): Promise<BroadcastRecord> {
    const record: BroadcastRecord = {
      ...row,
      id: `88888888-8888-4888-8888-${String(this.rows.length + 1).padStart(12, '0')}`,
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
  async addRecipients(_id: string, userIds: readonly string[]): Promise<string[]> {
    this.recipients.push([...userIds]);
    return [...userIds];
  }
  async markPageSent(): Promise<void> {}
  async complete(id: string, status: 'sent' | 'failed', at: Date): Promise<boolean> {
    const index = this.rows.findIndex((row) => row.id === id);
    this.rows[index] = { ...(this.rows[index] as BroadcastRecord), status, completedAt: at };
    return true;
  }
  async trackingFor(): Promise<Map<string, unknown>> {
    return new Map();
  }
}

/* ---------------------------------------------------------------- harness */

const NETWORK_MEMBERS = [1, 2, 3, 4, 5, 6].map(member);

function harness() {
  const audiences = new BroadcastAudienceRegistry();
  const groups = source('group', GROUP, [member(1), member(2), ORGANIZER], [GROUP]);
  const networks = source(
    'network',
    NETWORK,
    [...NETWORK_MEMBERS, ORGANIZER],
    [NETWORK_GROUP_A, NETWORK_GROUP_B],
  );
  const events = source('event', EVENT, [member(1)], undefined);
  audiences.register(groups);
  audiences.register(networks);
  audiences.register(events);

  const rules = new SegmentRuleRegistry();
  const membership = new SetResolver(['group', 'joined_within'], {
    group: new Set([member(1), member(2), member(3), member(4), ORGANIZER]),
    joined_within: new Set([member(2), member(3), member(4), member(6)]),
  });
  const attendance = new SetResolver(['attended', 'rsvp_status'], {
    attended: new Set([member(1), member(3), member(4), member(5), ORGANIZER]),
    rsvp_status: new Set([member(3)]),
  });
  rules.register(membership);
  rules.register(attendance);

  const flags = { on: true, broadcasts: true };
  const flagService = {
    isOn: vi.fn(async (key: string) =>
      key === 'broadcast_segments' ? flags.on : flags.broadcasts,
    ),
  };
  const limits = { max: 3 };
  const config = {
    get: vi.fn(async (key: string) => {
      switch (key) {
        case 'broadcast.segments_max_per_subject':
          return limits.max;
        case 'broadcast.subject_limit':
        case 'broadcast.sender_limit':
          return { max: 10, windowHours: 24 };
        case 'broadcast.page_size':
          return 3;
        case 'broadcast.title_max_length':
          return 120;
        case 'broadcast.body_max_length':
          return 5_000;
        default:
          throw new Error(`unexpected config ${key}`);
      }
    }),
  };
  const store = new FakeSegmentStore();
  const segments = new SegmentService(
    store as unknown as SegmentStore,
    audiences,
    rules,
    flagService as never,
    config as never,
  );
  const broadcastStore = new FakeBroadcastStore();
  const trigger = vi.fn(async () => ({ notificationId: 'n', enqueued: 1 }));
  const broadcasts = new BroadcastService(
    broadcastStore as unknown as BroadcastStore,
    audiences,
    flagService as never,
    config as never,
    { trigger } as never,
    { add: vi.fn(async () => undefined) } as never,
    undefined,
    segments,
  );
  return {
    audiences,
    rules,
    membership,
    attendance,
    flags,
    limits,
    store,
    segments,
    broadcasts,
    broadcastStore,
    trigger,
    networks,
  };
}

const NEW_ACTIVE: SegmentRule[] = [
  { kind: 'joined_within', days: 30 },
  { kind: 'attended', withinDays: 90 },
];

/* ------------------------------------------------------------------ tests */

describe('SegmentRuleRegistry', () => {
  it('intersects the rules, asking each only about the survivors of the one before', async () => {
    const h = harness();
    const scope: SegmentScope = { subjectType: 'network', subjectId: NETWORK, groupIds: ['g'] };
    const everyone = [...NETWORK_MEMBERS];
    expect(await h.rules.matching(scope, NEW_ACTIVE, everyone, NOW)).toEqual([
      member(3),
      member(4),
    ]);
    expect(h.membership.asked[0]?.userIds).toEqual(everyone);
    // `attended` is asked about joined_within's four, not all six.
    expect(h.attendance.asked[0]?.userIds).toEqual([member(2), member(3), member(4), member(6)]);
    expect(h.attendance.asked[0]?.scope).toBe(scope);
  });

  it('answers the same in either order — a conjunction, not a pipeline', async () => {
    const h = harness();
    const scope: SegmentScope = { subjectType: 'network', subjectId: NETWORK, groupIds: [] };
    const forwards = await h.rules.matching(scope, NEW_ACTIVE, NETWORK_MEMBERS, NOW);
    const backwards = await h.rules.matching(scope, NEW_ACTIVE.toReversed(), NETWORK_MEMBERS, NOW);
    expect(backwards.toSorted()).toEqual(forwards.toSorted());
  });

  it('each rule alone matches exactly its own set, among the candidates', async () => {
    const h = harness();
    const scope: SegmentScope = { subjectType: 'network', subjectId: NETWORK, groupIds: [] };
    const candidates = [...NETWORK_MEMBERS];
    const cases: [SegmentRule, string[]][] = [
      [{ kind: 'group', groupIds: [NETWORK_GROUP_A] }, [1, 2, 3, 4].map(member)],
      [{ kind: 'joined_within', days: 7 }, [2, 3, 4, 6].map(member)],
      [{ kind: 'attended', withinDays: 7 }, [1, 3, 4, 5].map(member)],
      [{ kind: 'rsvp_status', eventId: EVENT, statuses: ['going'] }, [member(3)]],
    ];
    for (const [rule, expected] of cases) {
      // oxlint-disable-next-line no-await-in-loop -- one rule at a time
      expect(await h.rules.matching(scope, [rule], candidates, NOW)).toEqual(expected);
    }
  });

  it('stops asking once nobody is left', async () => {
    const h = harness();
    const scope: SegmentScope = { subjectType: 'group', subjectId: GROUP, groupIds: [GROUP] };
    const rules: SegmentRule[] = [
      { kind: 'rsvp_status', eventId: EVENT, statuses: ['going'] },
      { kind: 'joined_within', days: 30 },
    ];
    expect(await h.rules.matching(scope, rules, [member(1)], NOW)).toEqual([]);
    expect(h.membership.asked).toEqual([]);
  });

  it('fails closed on a rule nothing answers', async () => {
    const h = harness();
    const scope: SegmentScope = { subjectType: 'group', subjectId: GROUP, groupIds: [GROUP] };
    await expect(
      h.rules.matching(scope, [{ kind: 'topics', interests: ['hiking'] }], [member(1)], NOW),
    ).rejects.toBeInstanceOf(UnknownSegmentRuleError);
  });

  it('a second registration for a kind replaces the first instead of crashing the boot', () => {
    const h = harness();
    const again = new SetResolver(['attended'], {});
    expect(() => h.rules.register(again)).not.toThrow();
    expect(h.rules.resolverFor('attended')).toBe(again);
    expect(h.rules.registeredKinds()).toEqual([
      'attended',
      'group',
      'joined_within',
      'rsvp_status',
    ]);
  });
});

describe('SegmentService — saving', () => {
  const input = (overrides: Record<string, unknown> = {}) => ({
    subjectType: 'network' as const,
    subjectId: NETWORK,
    name: 'New and active',
    rules: NEW_ACTIVE,
    ...overrides,
  });

  it('saves a segment for somebody who may address the subject', async () => {
    const h = harness();
    const view = await h.segments.create(actor(), input({ name: '  New and active ' }), NOW);
    expect(view).toMatchObject({
      subjectType: 'network',
      subjectId: NETWORK,
      name: 'New and active',
      rules: NEW_ACTIVE,
      createdAt: NOW.toISOString(),
    });
    expect(h.store.rows[0]?.createdBy).toBe(ORGANIZER);
  });

  it('asks the flag first, and an unreadable flag is off', async () => {
    const h = harness();
    h.flags.on = false;
    const off = await refusal(async () => h.segments.create(actor(), input(), NOW));
    expect(off).toBeInstanceOf(ForbiddenException);
    expect(bodyOf(off)['reason']).toBe('flag');

    const h2 = harness();
    (h2.segments as unknown as { flags: { isOn: () => Promise<boolean> } }).flags.isOn =
      async () => {
        throw new Error('redis down');
      };
    expect(await refusal(async () => h2.segments.create(actor(), input(), NOW))).toBeInstanceOf(
      ForbiddenException,
    );
    expect(h2.store.rows).toEqual([]);
  });

  it('refuses a stranger, an unknown subject and a subject that holds no segments', async () => {
    const h = harness();
    const stranger = await refusal(async () => h.segments.create(actor(STRANGER), input(), NOW));
    expect(stranger).toBeInstanceOf(ForbiddenException);
    expect(bodyOf(stranger)['reason']).toBe('not_permitted');
    expect(
      await refusal(async () => h.segments.create(actor(), input({ subjectId: GROUP }), NOW)),
    ).toBeInstanceOf(NotFoundException);
    // An event's source registers no `segmentScope`.
    expect(
      await refusal(async () =>
        h.segments.create(actor(), input({ subjectType: 'event', subjectId: EVENT }), NOW),
      ),
    ).toBeInstanceOf(NotFoundException);
  });

  it('binds the vocabulary’s problem to its rule: a group segment cannot pick groups', async () => {
    const h = harness();
    const error = await refusal(async () =>
      h.segments.create(
        actor(),
        input({
          subjectType: 'group',
          subjectId: GROUP,
          rules: [
            { kind: 'attended', withinDays: 30 },
            { kind: 'group', groupIds: [GROUP] },
          ],
        }),
        NOW,
      ),
    );
    expect(error).toBeInstanceOf(UnprocessableEntityException);
    expect(bodyOf(error)['fieldErrors']).toEqual([
      expect.objectContaining({ field: 'rules.1', code: 'not_for_subject' }),
    ]);
  });

  it('binds the owner’s problem to its rule’s field, asked within the subject’s scope', async () => {
    const h = harness();
    h.membership.problems.group = [
      { field: 'groupIds', code: 'not_in_network', message: 'Not this network’s.' },
    ];
    const error = await refusal(async () =>
      h.segments.create(
        actor(),
        input({
          rules: [
            { kind: 'attended', withinDays: 30 },
            { kind: 'group', groupIds: [GROUP] },
          ],
        }),
        NOW,
      ),
    );
    expect(bodyOf(error)['fieldErrors']).toEqual([
      { field: 'rules.1.groupIds', code: 'not_in_network', message: 'Not this network’s.' },
    ]);
    expect(h.store.rows).toEqual([]);
  });

  it('a rule nothing answers is a field problem at save, not a crash', async () => {
    const h = harness();
    const error = await refusal(async () =>
      h.segments.create(
        actor(),
        input({ rules: [{ kind: 'topics', interests: ['hiking'] }] }),
        NOW,
      ),
    );
    expect(bodyOf(error)['fieldErrors']).toEqual([
      expect.objectContaining({ field: 'rules.0', code: 'unavailable' }),
    ]);
  });

  it('keeps a subject to `broadcast.segments_max_per_subject`', async () => {
    const h = harness();
    h.limits.max = 2;
    await h.segments.create(actor(), input({ name: 'One' }), NOW);
    await h.segments.create(actor(), input({ name: 'Two' }), NOW);
    const error = await refusal(async () =>
      h.segments.create(actor(), input({ name: 'Three' }), NOW),
    );
    expect(error).toBeInstanceOf(UnprocessableEntityException);
    expect(bodyOf(error)).toMatchObject({ reason: 'segments_full', max: 2 });
  });

  it('a taken name is the name field’s problem', async () => {
    const h = harness();
    await h.segments.create(actor(), input(), NOW);
    const error = await refusal(async () =>
      h.segments.create(actor(), input({ name: 'NEW AND ACTIVE' }), NOW),
    );
    expect(bodyOf(error)['fieldErrors']).toEqual([
      expect.objectContaining({ field: 'name', code: 'taken' }),
    ]);
  });
});

describe('SegmentService — reading, changing, deleting, counting', () => {
  async function saved() {
    const h = harness();
    const view = await h.segments.create(
      actor(),
      { subjectType: 'network', subjectId: NETWORK, name: 'New and active', rules: NEW_ACTIVE },
      NOW,
    );
    return { h, view };
  }

  it('lists and reads for the subject’s organizers; anybody else gets one 404', async () => {
    const { h, view } = await saved();
    expect((await h.segments.list(actor(), 'network', NETWORK)).items).toEqual([view]);
    expect(await h.segments.get(actor(), view.id)).toEqual(view);
    expect(await refusal(async () => h.segments.get(actor(STRANGER), view.id))).toBeInstanceOf(
      NotFoundException,
    );
    expect(
      await refusal(async () => h.segments.get(actor(), '77777777-7777-4777-8777-777777777777')),
    ).toBeInstanceOf(NotFoundException);
  });

  it('counts a saved segment across every page of the subject’s members', async () => {
    const { h, view } = await saved();
    expect(await h.segments.countSaved(actor(), view.id, NOW)).toEqual({
      count: 2,
      population: NETWORK_MEMBERS.length + 1,
    });
  });

  it('counts a draft without saving it, refusing what could not be saved', async () => {
    const h = harness();
    expect(
      await h.segments.countDraft(
        actor(),
        {
          subjectType: 'network',
          subjectId: NETWORK,
          rules: [{ kind: 'attended', withinDays: 7 }],
        },
        NOW,
      ),
    ).toEqual({ count: 5, population: 7 });
    expect(h.store.rows).toEqual([]);
    const error = await refusal(async () =>
      h.segments.countDraft(
        actor(),
        { subjectType: 'group', subjectId: GROUP, rules: [{ kind: 'group', groupIds: [GROUP] }] },
        NOW,
      ),
    );
    expect(error).toBeInstanceOf(UnprocessableEntityException);
  });

  it('re-judges changed rules, and keeps the name when only the rules change', async () => {
    const { h, view } = await saved();
    h.membership.problems.group = [{ field: 'groupIds', code: 'not_in_network', message: 'No.' }];
    expect(
      await refusal(async () =>
        h.segments.update(actor(), view.id, { rules: [{ kind: 'group', groupIds: [GROUP] }] }, NOW),
      ),
    ).toBeInstanceOf(UnprocessableEntityException);
    const later = new Date(NOW.getTime() + 60_000);
    const renamed = await h.segments.update(actor(), view.id, { name: 'Regulars' }, later);
    expect(renamed).toMatchObject({ name: 'Regulars', rules: NEW_ACTIVE });
    expect(renamed.updatedAt).toBe(later.toISOString());
  });

  it('deletes with the flag off, and only for the subject’s organizers', async () => {
    const { h, view } = await saved();
    h.flags.on = false;
    expect(
      await refusal(async () => h.segments.update(actor(), view.id, { name: 'X' }, NOW)),
    ).toBeInstanceOf(ForbiddenException);
    expect(await refusal(async () => h.segments.delete(actor(STRANGER), view.id))).toBeInstanceOf(
      NotFoundException,
    );
    await h.segments.delete(actor(), view.id);
    expect(h.store.rows).toEqual([]);
  });
});

describe('SegmentService — the Super Admin’s list (P100g)', () => {
  it('pages every subject’s segments newest first, without asking the flag or the subject', async () => {
    const h = harness();
    const first = await h.segments.create(
      actor(),
      { subjectType: 'network', subjectId: NETWORK, name: 'One', rules: NEW_ACTIVE },
      new Date('2026-09-01T00:00:00.000Z'),
    );
    const second = await h.segments.create(
      actor(),
      { subjectType: 'network', subjectId: NETWORK, name: 'Two', rules: NEW_ACTIVE },
      new Date('2026-09-02T00:00:00.000Z'),
    );
    h.flags.on = false;

    const page = await h.segments.adminList({ limit: 1 });
    expect(page.items).toEqual([second]);
    expect(page.nextCursor).toBe(`2026-09-02T00:00:00.000Z|${second.id}`);
    expect(AdminSegmentListSchema.safeParse(page).success).toBe(true);

    const rest = await h.segments.adminList({ limit: 1, cursor: page.nextCursor ?? undefined });
    expect(rest).toEqual({ items: [first], nextCursor: null });

    expect((await h.segments.adminList({ subjectType: 'group', limit: 5 })).items).toEqual([]);
    expect(
      (await h.segments.adminList({ subjectId: NETWORK, limit: 5 })).items.map((view) => view.id),
    ).toEqual([second.id, first.id]);
  });

  it('refuses a cursor it did not issue', async () => {
    const h = harness();
    const cursors = ['nonsense', `not-a-date|${NETWORK}`, '2026-09-01T00:00:00.000Z|x'];
    const refusals = await Promise.all(
      cursors.map(async (cursor) =>
        h.segments.adminList({ cursor, limit: 5 }).catch((caught: unknown) => caught),
      ),
    );
    for (const refused of refusals) expect(refused).toMatchObject({ reason: 'invalid' });
  });
});

describe('a campaign — a broadcast to a saved segment', () => {
  async function campaign() {
    const h = harness();
    const segment = await h.segments.create(
      actor(),
      { subjectType: 'network', subjectId: NETWORK, name: 'New and active', rules: NEW_ACTIVE },
      NOW,
    );
    const send = (overrides: Record<string, unknown> = {}) =>
      h.broadcasts.send(
        actor(),
        {
          subjectType: 'network',
          subjectId: NETWORK,
          audience: { kind: 'segment', segmentId: segment.id },
          title: 'Saturday social',
          body: 'First round is on the network.',
          ...overrides,
        },
        NOW,
      );
    return { h, segment, send };
  }

  it('is counted at send, and the rules it was sent with are frozen on the row', async () => {
    const { h, segment, send } = await campaign();
    const view = await send();
    expect(view.audience).toBe('segment');
    expect(view.tracking.targeted).toBe(2);
    expect(h.broadcastStore.rows[0]).toMatchObject({
      audienceKind: 'segment',
      segmentId: segment.id,
      segmentRules: NEW_ACTIVE,
      customUserIds: null,
    });
  });

  it('fans out page by page over the members, narrowed by the frozen rules', async () => {
    const { h, segment, send } = await campaign();
    const view = await send();
    // An edit after the send changes the next campaign, not this one.
    await h.segments.update(
      actor(),
      segment.id,
      { rules: [{ kind: 'attended', withinDays: 90 }] },
      NOW,
    );
    let job: { broadcastId: string; cursor: string | null; page: number } | null = {
      broadcastId: view.id,
      cursor: null,
      page: 0,
    };
    while (job !== null) {
      // oxlint-disable-next-line no-await-in-loop -- one page, then the next
      job = (await h.broadcasts.fanOutPage(job, NOW)).next;
    }
    // Seven members at three a page: three pages read, two people addressed.
    expect(h.broadcastStore.recipients).toEqual([[member(3)], [member(4)], []]);
    expect(h.trigger).toHaveBeenCalledTimes(2);
    expect(h.broadcastStore.rows[0]?.status).toBe('sent');
  });

  it('never addresses the sender, even when the rules match them', async () => {
    const h = harness();
    const segment = await h.segments.create(
      actor(),
      {
        subjectType: 'network',
        subjectId: NETWORK,
        name: 'Attended',
        rules: [{ kind: 'attended', withinDays: 30 }],
      },
      NOW,
    );
    const view = await h.broadcasts.send(
      actor(),
      {
        subjectType: 'network',
        subjectId: NETWORK,
        audience: { kind: 'segment', segmentId: segment.id },
        title: 'T',
        body: 'B',
      },
      NOW,
    );
    let job: { broadcastId: string; cursor: string | null; page: number } | null = {
      broadcastId: view.id,
      cursor: null,
      page: 0,
    };
    while (job !== null) {
      // oxlint-disable-next-line no-await-in-loop -- one page, then the next
      job = (await h.broadcasts.fanOutPage(job, NOW)).next;
    }
    expect(h.broadcastStore.recipients.flat()).not.toContain(ORGANIZER);
    expect(h.broadcastStore.recipients.flat().toSorted()).toEqual([1, 3, 4, 5].map(member));
  });

  it('asks the segments flag as well as the broadcasts one', async () => {
    const { h, send } = await campaign();
    h.flags.on = false;
    const error = await refusal(async () => send());
    expect(error).toBeInstanceOf(ForbiddenException);
    expect(bodyOf(error)['message']).toBe('Saved segments are not available here.');
    expect(h.broadcastStore.rows).toEqual([]);
  });

  it('a segment of another subject is not this subject’s audience', async () => {
    const { h, segment } = await campaign();
    const error = await refusal(async () =>
      h.broadcasts.send(
        actor(),
        {
          subjectType: 'group',
          subjectId: GROUP,
          audience: { kind: 'segment', segmentId: segment.id },
          title: 'T',
          body: 'B',
        },
        NOW,
      ),
    );
    expect(error).toBeInstanceOf(NotFoundException);
  });

  it('an event has no segment audience, and a preview or export of one is refused', async () => {
    const { h, segment } = await campaign();
    const error = await refusal(async () =>
      h.broadcasts.send(
        actor(),
        {
          subjectType: 'event',
          subjectId: EVENT,
          audience: { kind: 'segment', segmentId: segment.id },
          title: 'T',
          body: 'B',
        },
        NOW,
      ),
    );
    expect(error).toBeInstanceOf(BadRequestException);
    expect(
      await refusal(async () => h.broadcasts.preview(actor(), 'network', NETWORK, 'segment')),
    ).toBeInstanceOf(BadRequestException);
  });

  it('a segment that matches nobody is an empty audience, not a sent campaign', async () => {
    const h = harness();
    const segment = await h.segments.create(
      actor(),
      {
        subjectType: 'group',
        subjectId: GROUP,
        name: 'Nobody',
        rules: [{ kind: 'rsvp_status', eventId: EVENT, statuses: ['going'] }],
      },
      NOW,
    );
    const error = await refusal(async () =>
      h.broadcasts.send(
        actor(),
        {
          subjectType: 'group',
          subjectId: GROUP,
          audience: { kind: 'segment', segmentId: segment.id },
          title: 'T',
          body: 'B',
        },
        NOW,
      ),
    );
    expect(bodyOf(error)['reason']).toBe('empty_audience');
  });

  it('a sender wired without segments refuses a campaign rather than guessing', async () => {
    const h = harness();
    const bare = new BroadcastService(
      h.broadcastStore as unknown as BroadcastStore,
      h.audiences,
      { isOn: async () => true } as never,
      { get: async () => 3 } as never,
      { trigger: vi.fn() } as never,
      { add: vi.fn() } as never,
    );
    await expect(
      bare.send(
        actor(),
        {
          subjectType: 'network',
          subjectId: NETWORK,
          audience: { kind: 'segment', segmentId: member(1) },
          title: 'T',
          body: 'B',
        },
        NOW,
      ),
    ).rejects.toBeInstanceOf(BroadcastRejectedError);
  });
});
