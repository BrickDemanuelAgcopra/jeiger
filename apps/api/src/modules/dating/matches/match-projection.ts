/**
 * The match row as one viewer sees it — pure, so the controller's shape is
 * table-tested without a store (P67 · `DATE-4`).
 *
 * `status` is projected as `expired` once the deadline has passed even
 * before the job flips the row (the column decides, P58), and `chat` is the
 * same `matchChatDecision` the send path asks — so what the screen says
 * about the lock is what the next message would be told.
 */

import {
  extendDecision,
  matchChatDecision,
  matchTimerLapsed,
  rematchDecision,
  type DatingMatch,
  type MatchRelation,
} from '@jeiger/contracts';

import type { MatchRow } from './match.entity.js';

export interface MatchProjectionRules {
  readonly extendHours: number;
  /** `match.extend_limit`, or `null` while unset (extends are refused). */
  readonly extendLimit: number | null;
  /** `can('dating.extend')` without spending. */
  readonly extendGrant: { readonly allowed: boolean; readonly reason?: string | undefined };
  /** `can('dating.rematch')` without spending. */
  readonly rematchGrant: { readonly allowed: boolean; readonly reason?: string | undefined };
  readonly chatsWritableWhenModeOff: boolean;
}

/**
 * P71 · `DATE-7`: what a row looks like to the viewer beyond its own columns.
 * `snoozePause` — the row is paused while both people are in Date Mode, so
 * the pause is a snooze's and the chat stays writable ("keep chats");
 * `counterpartAway` — the other person's Away status.
 */
export interface MatchPresence {
  readonly snoozePause: boolean;
  readonly counterpartAway: DatingMatch['counterpartAway'];
}

const NO_PRESENCE: MatchPresence = { snoozePause: false, counterpartAway: null };

/** The row as the contracts decision tables read it. */
export function toRelation(row: MatchRow): MatchRelation {
  return {
    status: row.status,
    userA: row.userA,
    userB: row.userB,
    firstMover: row.firstMover,
    firstMoveBypass: row.firstMoveBypass,
    firstMessageAt: row.firstMessageAt === null ? null : row.firstMessageAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    pausedAt: row.pausedAt === null ? null : row.pausedAt.toISOString(),
    extendCount: row.extendCount,
  };
}

export function otherPartyOf(row: Pick<MatchRow, 'userA' | 'userB'>, viewerId: string): string {
  return row.userA === viewerId ? row.userB : row.userA;
}

export function toDatingMatch(
  row: MatchRow,
  viewerId: string,
  now: Date,
  rules: MatchProjectionRules,
  presence: MatchPresence = NO_PRESENCE,
): DatingMatch {
  const relation = toRelation(row);
  const lapsed = matchTimerLapsed(relation, now);
  const status = lapsed ? 'expired' : row.status;

  const extend =
    rules.extendLimit === null
      ? { allowed: false, reason: 'unconfigured' }
      : extendDecision(relation, rules.extendLimit, now) === 'extend'
        ? rules.extendGrant.allowed
          ? { allowed: true }
          : { allowed: false, reason: rules.extendGrant.reason ?? 'plan' }
        : { allowed: false, reason: extendDecision(relation, rules.extendLimit, now) };

  const rematchable = rematchDecision({ ...relation, status });
  const rematch =
    rematchable === 'rematch'
      ? rules.rematchGrant.allowed
        ? { allowed: true }
        : { allowed: false, reason: rules.rematchGrant.reason ?? 'plan' }
      : { allowed: false, reason: rematchable };

  const chat = matchChatDecision(relation, viewerId, now, {
    chatsWritable: presence.snoozePause || rules.chatsWritableWhenModeOff,
  });

  return {
    id: row.id,
    otherUserId: otherPartyOf(row, viewerId),
    status,
    conversationId: row.conversationId,
    firstMove: {
      mover: row.firstMover === null ? 'either' : row.firstMover === viewerId ? 'you' : 'them',
      bypass: row.firstMoveBypass,
      madeAt: row.firstMessageAt === null ? null : row.firstMessageAt.toISOString(),
    },
    expiresAt: row.expiresAt.toISOString(),
    pausedAt: row.pausedAt === null ? null : row.pausedAt.toISOString(),
    extend: {
      count: row.extendCount,
      limit: rules.extendLimit,
      hours: rules.extendHours,
      ...extend,
    },
    rematch: { count: row.rematchCount, ...rematch },
    chat: chat.allowed ? { writable: true, lock: null } : { writable: false, lock: chat.reason },
    counterpartAway: presence.counterpartAway,
    origin: row.origin,
    originEventId: row.originEventId,
    createdAt: row.createdAt.toISOString(),
  };
}

/** Whole hours left on a window, never below one — the `hoursLeft` template variable. */
export function hoursLeftOn(expiresAt: Date, now: Date): number {
  return Math.max(1, Math.ceil((expiresAt.getTime() - now.getTime()) / 3_600_000));
}
