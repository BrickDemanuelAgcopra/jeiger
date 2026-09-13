/**
 * An in-memory `GroupStore` and the small fakes the group specs share.
 *
 * The store is a fake rather than a mock because every one of P42's rules is
 * about *what ends up in the row*: the member count crossing the `active`
 * boundary, a ban surviving a leave, a question set being replaced rather than
 * merged. A `vi.fn()` returning a canned row would assert that a method was
 * called, which is not the same claim.
 *
 * It reproduces the three database behaviours the specs depend on, and nothing
 * else: `member_count` is clamped at zero exactly as the SQL's `GREATEST(0, …)`
 * clamps it, `upsertMember` updates the existing `(group, user)` row as the
 * unique index forces, and `setQuestions` replaces the whole set with new ids
 * as the delete-then-insert does.
 */

import { vi } from 'vitest';

import type { GroupMemberRow } from '../../../../src/modules/group/entities/group-member.entity.js';
import type { GroupQuestionRow } from '../../../../src/modules/group/entities/group-question.entity.js';
import type { GroupRow } from '../../../../src/modules/group/entities/group.entity.js';
import type { QuestionInput } from '../../../../src/modules/group/group.store.js';

export const ORGANIZER = 'aaaaaaaa-0000-4000-8000-000000000001';
export const MEMBER = 'aaaaaaaa-0000-4000-8000-000000000002';
export const OUTSIDER = 'aaaaaaaa-0000-4000-8000-000000000003';
export const GROUP = 'bbbbbbbb-0000-4000-8000-000000000001';
export const OTHER_GROUP = 'bbbbbbbb-0000-4000-8000-000000000002';
export const CATEGORY = 'cccccccc-0000-4000-8000-000000000001';
export const LOCATION = 'dddddddd-0000-4000-8000-000000000001';

export function groupRow(overrides: Partial<GroupRow> = {}): GroupRow {
  return {
    id: GROUP,
    slug: 'tuesday-bakers',
    name: 'Tuesday Bakers',
    description: 'We bake on Tuesdays.',
    coverMediaId: null,
    categoryId: null,
    locationId: null,
    currency: 'USD',
    socialLinks: [],
    status: 'approved',
    visibility: 'public',
    hiddenSections: [],
    privacyLocked: false,
    membershipPolicy: 'open',
    photoRequired: false,
    primaryOrganizerId: ORGANIZER,
    memberCount: 0,
    decisionNote: null,
    decidedBy: null,
    decidedAt: null,
    duplicateOfId: null,
    duplicateScore: null,
    policyFindings: [],
    createdBy: ORGANIZER,
    createdAt: new Date('2026-09-01T00:00:00.000Z'),
    updatedAt: new Date('2026-09-01T00:00:00.000Z'),
    ...overrides,
  } as GroupRow;
}

export function memberRow(overrides: Partial<GroupMemberRow> = {}): GroupMemberRow {
  return {
    id: 'eeeeeeee-0000-4000-8000-000000000001',
    groupId: GROUP,
    userId: MEMBER,
    status: 'active',
    customTitle: null,
    answers: {},
    decisionNote: null,
    decidedBy: null,
    decidedAt: null,
    joinedAt: new Date('2026-09-02T00:00:00.000Z'),
    lastActiveAt: new Date('2026-09-02T00:00:00.000Z'),
    createdAt: new Date('2026-09-02T00:00:00.000Z'),
    updatedAt: new Date('2026-09-02T00:00:00.000Z'),
    ...overrides,
  } as GroupMemberRow;
}

let sequence = 0;
const nextId = (prefix: string): string =>
  `${prefix}-0000-4000-8000-${String((sequence += 1)).padStart(12, '0')}`;

/** An in-memory `GroupStore`. See the header for the three behaviours it copies. */
export class FakeGroupStore {
  /*
   * `*Rows` rather than `groups`/`members`/`questions`: `members` is also a
   * *method* on `GroupStore`, and a field of the same name shadows it — which
   * shows up as "store.members is not a function" from whatever calls the
   * store, several files away from here.
   */
  readonly groupRows = new Map<string, GroupRow>();
  readonly memberRows = new Map<string, GroupMemberRow>();
  readonly questionRows = new Map<string, GroupQuestionRow[]>();
  /** Candidate rows the duplicate query would return, whatever the name. */
  duplicates: { id: string; name: string; locationId: string | null }[] = [];

  seedGroup(row: GroupRow = groupRow()): GroupRow {
    this.groupRows.set(row.id, row);
    return row;
  }

  seedMember(row: GroupMemberRow = memberRow()): GroupMemberRow {
    this.memberRows.set(`${row.groupId}:${row.userId}`, row);
    return row;
  }

  async findById(id: string): Promise<GroupRow | undefined> {
    return this.groupRows.get(id);
  }

  async findBySlug(slug: string): Promise<GroupRow | undefined> {
    return [...this.groupRows.values()].find((row) => row.slug === slug);
  }

  async findMany(ids: readonly string[]): Promise<Map<string, GroupRow>> {
    return new Map(
      ids.flatMap((id) => {
        const row = this.groupRows.get(id);
        return row === undefined ? [] : [[id, row] as const];
      }),
    );
  }

  async slugTaken(slug: string, exceptId?: string): Promise<boolean> {
    return [...this.groupRows.values()].some((row) => row.slug === slug && row.id !== exceptId);
  }

  async countOwned(userId: string): Promise<number> {
    return [...this.groupRows.values()].filter(
      (row) => row.primaryOrganizerId === userId && !['rejected', 'deleted'].includes(row.status),
    ).length;
  }

  async scanIds(after: string | null, limit: number): Promise<string[]> {
    return [...this.groupRows.keys()]
      .toSorted()
      .filter((id) => after === null || id > after)
      .slice(0, limit);
  }

  async list(filter: {
    statuses?: readonly string[];
    query?: string;
    limit: number;
    offset: number;
  }): Promise<{ items: GroupRow[]; total: number }> {
    const all = [...this.groupRows.values()].filter(
      (row) => filter.statuses === undefined || filter.statuses.includes(row.status),
    );
    return { items: all.slice(filter.offset, filter.offset + filter.limit), total: all.length };
  }

  async ownedBy(userId: string): Promise<GroupRow[]> {
    return [...this.groupRows.values()].filter((row) => row.primaryOrganizerId === userId);
  }

  async insert(row: Partial<GroupRow>): Promise<GroupRow> {
    const created = groupRow({ ...row, id: nextId('bbbbbbbb') } as Partial<GroupRow>);
    this.groupRows.set(created.id, created);
    return created;
  }

  async update(id: string, patch: Partial<GroupRow>): Promise<GroupRow | undefined> {
    const existing = this.groupRows.get(id);
    if (existing === undefined) return undefined;
    const next = { ...existing, ...patch } as GroupRow;
    this.groupRows.set(id, next);
    return next;
  }

  /** `GREATEST(0, member_count + delta)`, as the SQL clamps it. */
  async bumpMemberCount(id: string, delta: number): Promise<void> {
    const existing = this.groupRows.get(id);
    if (existing === undefined) return;
    this.groupRows.set(id, {
      ...existing,
      memberCount: Math.max(0, existing.memberCount + delta),
    } as GroupRow);
  }

  async questionsFor(groupId: string): Promise<GroupQuestionRow[]> {
    return this.questionRows.get(groupId) ?? [];
  }

  /** Delete-then-insert: the whole set is replaced and every id is new. */
  async setQuestions(
    groupId: string,
    questions: readonly QuestionInput[],
  ): Promise<GroupQuestionRow[]> {
    const rows = questions.map(
      (question, position) =>
        ({
          id: nextId('ffffffff'),
          groupId,
          position,
          prompt: question.prompt,
          required: question.required,
          createdAt: new Date(),
        }) as GroupQuestionRow,
    );
    this.questionRows.set(groupId, rows);
    return rows;
  }

  async member(groupId: string, userId: string): Promise<GroupMemberRow | undefined> {
    return this.memberRows.get(`${groupId}:${userId}`);
  }

  async memberById(id: string): Promise<GroupMemberRow | undefined> {
    return [...this.memberRows.values()].find((row) => row.id === id);
  }

  async members(filter: {
    groupId: string;
    statuses?: readonly string[];
    limit: number;
    offset: number;
  }): Promise<{ items: GroupMemberRow[]; total: number }> {
    const all = [...this.memberRows.values()].filter(
      (row) =>
        row.groupId === filter.groupId &&
        (filter.statuses === undefined || filter.statuses.includes(row.status)),
    );
    return { items: all.slice(filter.offset, filter.offset + filter.limit), total: all.length };
  }

  async membershipsOf(userId: string): Promise<GroupMemberRow[]> {
    return [...this.memberRows.values()].filter((row) => row.userId === userId);
  }

  /** Updates the existing `(group, user)` row, as the unique index forces. */
  async upsertMember(
    row: Partial<GroupMemberRow> & { groupId: string; userId: string },
  ): Promise<GroupMemberRow> {
    const key = `${row.groupId}:${row.userId}`;
    const existing = this.memberRows.get(key);
    const next = memberRow({
      ...existing,
      ...row,
      id: existing?.id ?? nextId('eeeeeeee'),
    } as Partial<GroupMemberRow>);
    this.memberRows.set(key, next);
    return next;
  }

  async updateMember(
    id: string,
    patch: Partial<GroupMemberRow>,
  ): Promise<GroupMemberRow | undefined> {
    for (const [key, row] of this.memberRows) {
      if (row.id !== id) continue;
      const next = { ...row, ...patch } as GroupMemberRow;
      this.memberRows.set(key, next);
      return next;
    }
    return undefined;
  }

  async activeMembershipGroupIds(userId: string): Promise<string[]> {
    return [...this.memberRows.values()]
      .filter((row) => row.userId === userId && row.status === 'active')
      .map((row) => row.groupId);
  }

  async deleteMembershipsFor(userId: string): Promise<string[]> {
    const removed: string[] = [];
    // Deleting from a `Map` while iterating it is defined behaviour; the
    // entry is simply skipped, which is what a `DELETE … RETURNING` does too.
    for (const [key, row] of this.memberRows) {
      if (row.userId !== userId) continue;
      removed.push(row.groupId);
      this.memberRows.delete(key);
    }
    return removed;
  }

  async duplicateCandidates(): Promise<{ id: string; name: string; locationId: string | null }[]> {
    return this.duplicates;
  }
}

/** A `DataSource` whose `transaction` just runs the callback with a stub manager. */
export const fakeDataSource = () =>
  ({
    transaction: async <T>(run: (manager: unknown) => Promise<T>): Promise<T> => run({}),
    manager: {},
  }) as never;

/** A `ConfigStore` serving these values and the catalogue default for anything else. */
export const fakeConfig = (values: Record<string, unknown> = {}) =>
  ({
    get: vi.fn(async (key: string) => {
      if (key in values) return values[key];
      const defaults: Record<string, unknown> = {
        'group.approval_required': true,
        'group.slug_rules': { minLength: 3, maxLength: 80, reserved: [] },
        'group.name_max_length': 120,
        'group.description_max_length': 5_000,
        'group.membership_questions_max': 5,
        'group.membership_answer_max_length': 1_000,
        'group.custom_title_max_length': 60,
        'group.max_social_links': 10,
        'group.allowed_domains': { schemes: ['https'], hosts: [] },
        'group.duplicate_thresholds': {
          nameSimilarity: 0.9,
          distanceM: 25_000,
          reviewScore: 0.9,
        },
      };
      return defaults[key];
    }),
  }) as never;

/** An `AuditService` that records what it was handed. */
export const fakeAudit = () => ({ record: vi.fn(async () => undefined) });

/** A `GroupEvents` that records what it published. */
export const fakeEvents = () => ({ updated: vi.fn(async () => undefined) });

/** A `NotificationsService` that records every trigger. */
export const fakeNotifications = () => ({
  trigger: vi.fn(async () => ({ notificationId: 'n1', enqueued: 1 })),
});
