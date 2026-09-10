/**
 * The social and messaging vocabularies (`SOC-1`, `INB-1`).
 *
 * These are closed sets a migration writes `CHECK`s from, so the assertions are
 * about *closure* and about the two pieces of behaviour that are logic rather
 * than a list: the friendship state machine and the pair normalisation.
 *
 * `friendshipPair` is the one function in this file with a real invariant. The
 * table's primary key is `(low, high)` with `CHECK (low < high)`, so a caller
 * that ordered a pair differently would either violate the check or write a
 * second row for a pair that already has one — which is a duplicate friendship
 * nothing would notice.
 */

import { describe, expect, it } from 'vitest';

import {
  ASSIGNABLE_BUSINESS_THREAD_STATUSES,
  BUSINESS_CONVERSATION_KIND,
  BUSINESS_THREAD_STATUSES,
  CHAT_CLIENT_EVENTS,
  CHAT_SERVER_EVENTS,
  CONVERSATION_KINDS,
  CONVERSATION_PARTICIPANT_ROLES,
  CREATABLE_CONVERSATION_KINDS,
  FOLLOW_TARGET_TYPES,
  FRIENDSHIP_STATES,
  FRIENDSHIP_TRANSITIONS,
  MESSAGE_KINDS,
  SendMessageInputSchema,
  USER_REPORT_REASONS,
  WS_NAMESPACES,
  friendshipPair,
  isFollowTargetType,
  isFriendshipTransitionAllowed,
} from '../src/index.js';

describe('the closed sets', () => {
  it.each([
    ['FRIENDSHIP_STATES', FRIENDSHIP_STATES],
    ['FOLLOW_TARGET_TYPES', FOLLOW_TARGET_TYPES],
    ['USER_REPORT_REASONS', USER_REPORT_REASONS],
    ['CONVERSATION_KINDS', CONVERSATION_KINDS],
    ['CREATABLE_CONVERSATION_KINDS', CREATABLE_CONVERSATION_KINDS],
    ['BUSINESS_THREAD_STATUSES', BUSINESS_THREAD_STATUSES],
    ['CONVERSATION_PARTICIPANT_ROLES', CONVERSATION_PARTICIPANT_ROLES],
    ['MESSAGE_KINDS', MESSAGE_KINDS],
  ])('%s has no duplicates', (_name, values) => {
    expect(new Set(values).size).toBe(values.length);
  });

  it('names feature map §24’s lead taxonomy exactly', () => {
    expect([...BUSINESS_THREAD_STATUSES]).toEqual(['new', 'open', 'replied', 'archived', 'spam']);
  });

  it('keeps `replied` out of the statuses a business may set by hand', () => {
    // It is the platform's to set, when somebody on the business side answers.
    // A team that could set it would be a team whose "unanswered leads" number
    // means nothing.
    expect(ASSIGNABLE_BUSINESS_THREAD_STATUSES).not.toContain('replied');
    expect([...ASSIGNABLE_BUSINESS_THREAD_STATUSES].toSorted()).toEqual(
      BUSINESS_THREAD_STATUSES.filter((status) => status !== 'replied').toSorted(),
    );
  });

  it('catalogues `match` and `event` without making them creatable', () => {
    // Both belong to modules that do not exist. A chat opened from the social
    // surface would have none of their rules attached — a dating chat with no
    // first-move timer is a way around `DATE-4`.
    expect(CONVERSATION_KINDS).toContain('match');
    expect(CONVERSATION_KINDS).toContain('event');
    expect(CREATABLE_CONVERSATION_KINDS).not.toContain('match');
    expect(CREATABLE_CONVERSATION_KINDS).not.toContain('event');
    for (const kind of CREATABLE_CONVERSATION_KINDS) {
      expect(CONVERSATION_KINDS).toContain(kind);
    }
  });

  it('names the one kind that carries a business once', () => {
    expect(BUSINESS_CONVERSATION_KIND).toBe('user_business');
    expect(CONVERSATION_KINDS).toContain(BUSINESS_CONVERSATION_KIND);
  });

  it('narrows a follow target safely', () => {
    expect(isFollowTargetType('business')).toBe(true);
    expect(isFollowTargetType('event')).toBe(false);
  });

  it('carries no `blocked` friendship state', () => {
    // A block is its own row in its own table. Folding it in would make
    // "unblock" mean "restore the friendship", which is what somebody who
    // blocked a person did not ask for.
    expect(FRIENDSHIP_STATES).not.toContain('blocked');
  });
});

describe('friendshipPair', () => {
  it('normalises either order to the same pair', () => {
    expect(friendshipPair('b', 'a')).toEqual(friendshipPair('a', 'b'));
  });

  it('always puts the lexicographically smaller id first', () => {
    const { low, high } = friendshipPair('zzz', 'aaa');
    expect(low).toBe('aaa');
    expect(high).toBe('zzz');
    expect(low < high).toBe(true);
  });
});

describe('the friendship state machine', () => {
  it('lists a transition for every state', () => {
    for (const state of FRIENDSHIP_STATES) {
      expect(FRIENDSHIP_TRANSITIONS[state]).toBeDefined();
    }
  });

  it('names only catalogued states as targets', () => {
    for (const targets of Object.values(FRIENDSHIP_TRANSITIONS)) {
      for (const target of targets) expect(FRIENDSHIP_STATES).toContain(target);
    }
  });

  it('lets a declined or removed pair start over, and an accepted one only end', () => {
    expect(isFriendshipTransitionAllowed('declined', 'pending')).toBe(true);
    expect(isFriendshipTransitionAllowed('removed', 'pending')).toBe(true);
    expect(FRIENDSHIP_TRANSITIONS.accepted).toEqual(['removed']);
  });

  it('never lets a state transition to itself', () => {
    for (const state of FRIENDSHIP_STATES) {
      expect(isFriendshipTransitionAllowed(state, state)).toBe(false);
    }
  });
});

describe('SendMessageInputSchema', () => {
  it('refuses a message that is neither text nor an attachment', () => {
    expect(SendMessageInputSchema.safeParse({}).success).toBe(false);
    expect(SendMessageInputSchema.safeParse({ body: '' }).success).toBe(false);
    expect(SendMessageInputSchema.safeParse({ attachmentIds: [] }).success).toBe(false);
  });

  it('accepts either one alone', () => {
    expect(SendMessageInputSchema.safeParse({ body: 'hi' }).success).toBe(true);
    expect(
      SendMessageInputSchema.safeParse({
        attachmentIds: ['3f2504e0-4f89-41d3-9a0c-0305e82c3301'],
      }).success,
    ).toBe(true);
  });
});

describe('the WebSocket contract', () => {
  it('names the two namespaces PDD §14 gives', () => {
    expect(WS_NAMESPACES).toEqual({ chat: '/ws/chat', notifications: '/ws/notifications' });
  });

  it('offers no way for a client to send a message over the socket', () => {
    // A message is a POST, so it goes through the same validation, entitlement,
    // rate-limit and idempotency path as every other mutation. A socket that
    // could write would be a second, thinner write path to the same table.
    expect(Object.values(CHAT_CLIENT_EVENTS)).toEqual([
      'conversation:join',
      'conversation:leave',
      'conversation:typing',
    ]);
  });

  it('keeps the client and server typing events on one name, so a relay is one hop', () => {
    expect(CHAT_CLIENT_EVENTS.typing).toBe(CHAT_SERVER_EVENTS.typing);
  });
});
