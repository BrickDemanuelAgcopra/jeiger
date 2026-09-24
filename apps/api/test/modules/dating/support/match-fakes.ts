/**
 * Fakes for the match tests (P67) — one per port `MatchService` depends on,
 * each the size of the port and no larger. The store is in memory with the
 * same rollback-on-throw transaction the swipe fake has.
 */

import type { MatchStatus } from '@jeiger/contracts';

import type { MatchRow } from '../../../../src/modules/dating/matches/match.entity.js';
import type {
  MatchListQuery,
  MatchPatch,
  NewMatch,
} from '../../../../src/modules/dating/matches/match.store.js';
import { encodeCursor } from '../../../../src/modules/dating/matches/match.store.js';
import type { MatchChange } from '../../../../src/modules/dating/dating.events.js';
import type { NotificationTrigger } from '../../../../src/modules/notification/notification.types.js';
import type { MatchChatsPort } from '../../../../src/modules/social/messaging/match-chats.port.js';

const MANAGER = { fake: true } as const;

export const MATCH_ID = '99999999-0000-4000-8000-000000000001';
export const CONVERSATION_ID = '77777777-0000-4000-8000-000000000001';

export function matchRow(overrides: Partial<MatchRow> = {}): MatchRow {
  const createdAt = overrides.createdAt ?? new Date('2026-09-17T12:00:00.000Z');
  return {
    id: MATCH_ID,
    userA: 'bbbbbbbb-0000-4000-8000-000000000002',
    userB: 'cccccccc-0000-4000-8000-000000000003',
    status: 'active',
    conversationId: CONVERSATION_ID,
    firstMover: null,
    firstMoveBypass: false,
    firstMessageAt: null,
    expiresAt: new Date(createdAt.getTime() + 24 * 3_600_000),
    pausedAt: null,
    extendCount: 0,
    rematchCount: 0,
    unmatchedBy: null,
    unmatchedAt: null,
    expiredAt: null,
    origin: 'mutual_like',
    originEventId: null,
    createdAt,
    updatedAt: createdAt,
    ...overrides,
  };
}

export class FakeMatchStore {
  readonly rows = new Map<string, MatchRow>();
  readonly locks: string[] = [];
  private sequence = 0;

  seed(row: MatchRow): MatchRow {
    this.rows.set(row.id, row);
    return row;
  }

  async transaction<T>(work: (manager: never) => Promise<T>): Promise<T> {
    const before = new Map([...this.rows].map(([id, row]) => [id, { ...row }]));
    try {
      return await work(MANAGER as never);
    } catch (error) {
      this.rows.clear();
      for (const [id, row] of before) this.rows.set(id, row);
      throw error;
    }
  }

  async lockPair(_manager: unknown, a: string, b: string): Promise<void> {
    this.locks.push(`pair:${[a, b].toSorted().join(':')}`);
  }

  async lockRow(_manager: unknown, id: string): Promise<MatchRow | null> {
    this.locks.push(`row:${id}`);
    return this.rows.get(id) ?? null;
  }

  async find(id: string): Promise<MatchRow | null> {
    return this.rows.get(id) ?? null;
  }

  async findByPair(a: string, b: string): Promise<MatchRow | null> {
    const [userA, userB] = a < b ? [a, b] : [b, a];
    return (
      [...this.rows.values()].find((row) => row.userA === userA && row.userB === userB) ?? null
    );
  }

  async findByConversation(conversationId: string): Promise<MatchRow | null> {
    return [...this.rows.values()].find((row) => row.conversationId === conversationId) ?? null;
  }

  async insert(_manager: unknown, input: NewMatch): Promise<MatchRow> {
    this.sequence += 1;
    const row = matchRow({
      id: `99999999-0000-4000-8000-${String(this.sequence).padStart(12, '0')}`,
      userA: input.userA,
      userB: input.userB,
      conversationId: null,
      firstMover: input.firstMover,
      firstMoveBypass: input.firstMoveBypass,
      expiresAt: input.expiresAt,
      origin: input.origin,
      originEventId: input.originEventId,
      createdAt: input.createdAt,
      updatedAt: input.createdAt,
    });
    this.rows.set(row.id, row);
    return row;
  }

  async update(_manager: unknown, id: string, patch: MatchPatch): Promise<MatchRow> {
    const row = this.rows.get(id);
    if (row === undefined) throw new Error(`no match ${id}`);
    const next = { ...row, ...patch, updatedAt: new Date() } as MatchRow;
    this.rows.set(id, next);
    return next;
  }

  async attachConversation(id: string, conversationId: string): Promise<boolean> {
    const row = this.rows.get(id);
    if (row === undefined || row.conversationId !== null) return false;
    this.rows.set(id, { ...row, conversationId });
    return true;
  }

  async recordFirstMove(conversationId: string, at: Date): Promise<MatchRow | null> {
    const row = await this.findByConversation(conversationId);
    if (row === null || row.status !== 'active' || row.firstMessageAt !== null) return null;
    const next = { ...row, firstMessageAt: at };
    this.rows.set(row.id, next);
    return next;
  }

  async listFor(userId: string, query: MatchListQuery): Promise<MatchRow[]> {
    let mine = [...this.rows.values()].filter(
      (row) =>
        (row.userA === userId || row.userB === userId) &&
        (query.status === undefined || row.status === query.status),
    );
    mine.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (b.id < a.id ? -1 : 1));
    if (query.cursor) {
      const index = mine.findIndex((row) => encodeCursor(row) === query.cursor);
      mine = index === -1 ? mine : mine.slice(index + 1);
    }
    return mine.slice(0, query.limit);
  }

  async isActiveMatch(a: string, b: string): Promise<boolean> {
    const row = await this.findByPair(a, b);
    return row !== null && row.status === 'active';
  }

  /** P69. The other seat of an active match the caller holds. */
  async activeCounterpartOf(userId: string, matchId: string): Promise<string | null> {
    const row = this.rows.get(matchId);
    if (row === undefined || row.status !== 'active') return null;
    if (row.userA === userId) return row.userB;
    if (row.userB === userId) return row.userA;
    return null;
  }

  async counterpartsOf(userId: string): Promise<string[]> {
    return [...this.rows.values()]
      .filter((row) => row.userA === userId || row.userB === userId)
      .map((row) => (row.userA === userId ? row.userB : row.userA));
  }

  async runningFor(userId: string): Promise<MatchRow[]> {
    return [...this.rows.values()].filter(
      (row) =>
        (row.userA === userId || row.userB === userId) &&
        row.status === 'active' &&
        row.firstMessageAt === null &&
        row.pausedAt === null,
    );
  }

  async pausedFor(userId: string): Promise<MatchRow[]> {
    return [...this.rows.values()].filter(
      (row) =>
        (row.userA === userId || row.userB === userId) &&
        row.status === 'active' &&
        row.pausedAt !== null,
    );
  }

  async eraseFor(userId: string): Promise<number> {
    let removed = 0;
    for (const [id, row] of this.rows) {
      if (row.userA === userId || row.userB === userId) {
        this.rows.delete(id);
        removed += 1;
      }
    }
    return removed;
  }

  async exportFor(userId: string): Promise<MatchRow[]> {
    return [...this.rows.values()].filter((row) => row.userA === userId || row.userB === userId);
  }

  statusOf(id: string): MatchStatus | undefined {
    return this.rows.get(id)?.status;
  }
}

/** `QueueService` as the service uses it: `add` and `queueFor().remove`. */
export class FakeQueues {
  readonly added: {
    queue: string;
    name: string;
    data: unknown;
    options: Record<string, unknown>;
  }[] = [];
  readonly removed: string[] = [];
  failAdd = false;

  async add(queue: string, name: string, data: unknown, options: Record<string, unknown> = {}) {
    if (this.failAdd) throw new Error('redis is down');
    this.added.push({ queue, name, data, options });
    return { id: String(options['jobId'] ?? this.added.length) };
  }

  queueFor(): { remove: (id: string) => Promise<number> } {
    return {
      remove: async (id) => {
        this.removed.push(id);
        return 1;
      },
    };
  }

  keys(): string[] {
    return this.added.map((job) => String(job.options['idempotencyKey']));
  }
}

export class FakeMatchChats implements MatchChatsPort {
  readonly opened: { matchId: string; userIds: readonly [string, string] }[] = [];
  readonly reopened: string[] = [];
  readonly hidden: string[] = [];
  failOpen = false;
  failHide = false;
  private sequence = 0;

  async open(input: { readonly matchId: string; readonly userIds: readonly [string, string] }) {
    if (this.failOpen) throw new Error('social is down');
    this.opened.push(input);
    this.sequence += 1;
    return {
      conversationId: `77777777-0000-4000-8000-${String(this.sequence).padStart(12, '0')}`,
      created: true,
    };
  }

  async reopen(matchId: string): Promise<void> {
    this.reopened.push(matchId);
  }

  async hide(matchId: string): Promise<void> {
    if (this.failHide) throw new Error('social is down');
    this.hidden.push(matchId);
  }

  readonly verificationLines: { matchId: string; requesterId: string }[] = [];
  failVerificationLine = false;

  async postVerificationRequest(matchId: string, requesterId: string) {
    if (this.failVerificationLine) throw new Error('social is down');
    this.verificationLines.push({ matchId, requesterId });
    return { messageId: `line-${String(this.verificationLines.length)}` };
  }
}

export class FakeTrustReports {
  readonly filed: { reporterId: string; input: Record<string, unknown> }[] = [];
  fail = false;

  async file(reporterId: string, input: Record<string, unknown>) {
    if (this.fail) throw new Error('trust is down');
    this.filed.push({ reporterId, input });
    return { reportId: 'r1', caseId: 'c1' };
  }
}

export class FakeDatingLikes {
  readonly mutual = new Set<string>();

  setMutual(a: string, b: string, value = true): void {
    const key = [a, b].toSorted().join(':');
    if (value) this.mutual.add(key);
    else this.mutual.delete(key);
  }

  async isMutualLike(a: string, b: string): Promise<boolean> {
    return this.mutual.has([a, b].toSorted().join(':'));
  }

  async hasLiveLike(): Promise<boolean> {
    return false;
  }

  async likersAmong(): Promise<ReadonlySet<string>> {
    return new Set();
  }
}

export class FakeFlags {
  readonly on = new Map<string, boolean>();
  readonly asked: { key: string; context: unknown }[] = [];
  throws = false;

  async isOn(key: string, context?: unknown): Promise<boolean> {
    if (this.throws) throw new Error('flags are down');
    this.asked.push({ key, context });
    return this.on.get(key) ?? false;
  }
}

export class FakeMatchNotifications {
  readonly triggered: NotificationTrigger[] = [];
  fail = false;

  async trigger(trigger: NotificationTrigger) {
    if (this.fail) throw new Error('notifications are down');
    this.triggered.push(trigger);
    return { notificationId: 'n1', enqueued: trigger.recipients.length };
  }

  keys(): string[] {
    return this.triggered.map((trigger) => trigger.idempotencyKey ?? '');
  }
}

export class FakeMatchEvents {
  readonly created: { matchId: string }[] = [];
  readonly updated: { matchId: string; change: MatchChange; actorId: string | null }[] = [];

  async matchCreated(event: { matchId: string }): Promise<void> {
    this.created.push(event);
  }

  async matchUpdated(event: { matchId: string; change: MatchChange; actorId: string | null }) {
    this.updated.push({ matchId: event.matchId, change: event.change, actorId: event.actorId });
  }

  changes(): MatchChange[] {
    return this.updated.map((event) => event.change);
  }
}
