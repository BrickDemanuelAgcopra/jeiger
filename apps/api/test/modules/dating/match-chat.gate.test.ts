/**
 * `MatchChatGate` (P67): the `match` kind's rules as `modules/social` asks
 * them — the mover writes first, both after; a paused match follows
 * `dating.mode_off_effects.chatsWritable` at the sender's region; a chat with
 * no match behind it, or a stranger, is refused with no reason; and a message
 * that landed records the first move.
 *
 * Mutation check: breaking the `first_move` branch of `matchChatDecision`
 * makes the first assertion below fail.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { MatchChatGate } from '../../../src/modules/dating/matches/match-chat.gate.js';
import { ConversationRulesRegistry } from '../../../src/modules/social/messaging/conversation-rules.registry.js';
import { ALICE, BOB, CARA, FakeDatingProfiles } from './support/dating-fakes.js';
import { CONVERSATION_ID, FakeMatchStore, matchRow } from './support/match-fakes.js';
import { FakeScopedConfig } from './support/swipe-fakes.js';

const NOW = new Date('2026-09-17T12:00:00.000Z');
const conversation = {
  id: CONVERSATION_ID,
  kind: 'match' as const,
  subjectType: 'match',
  subjectId: matchRow().id,
};

let store: FakeMatchStore;
let registry: ConversationRulesRegistry;
let config: FakeScopedConfig;
let profiles: FakeDatingProfiles;
let recordFirstMove: ReturnType<typeof vi.fn>;
let gate: MatchChatGate;

beforeEach(() => {
  store = new FakeMatchStore();
  registry = new ConversationRulesRegistry();
  config = new FakeScopedConfig();
  profiles = new FakeDatingProfiles();
  profiles.matchFacts.set(BOB, {
    userId: BOB,
    datingEnabled: true,
    gender: 'man',
    orientations: [],
    openingMoves: 0,
    country: 'DE',
  });
  recordFirstMove = vi.fn(async () => true);
  gate = new MatchChatGate(
    registry,
    store as never,
    { recordFirstMove } as never,
    config as never,
    profiles,
  );
  gate.onModuleInit();
});

describe('registration', () => {
  it('claims the match kind in the social registry, so a gated kind stops refusing', () => {
    expect(registry.claimed()).toEqual(['match']);
  });
});

describe('maySend', () => {
  it('lets the mover write first and the other only after — through the registry', async () => {
    store.seed(matchRow({ firstMover: ALICE }));
    expect(await registry.maySend(conversation, ALICE, NOW)).toEqual({ allowed: true });
    expect(await registry.maySend(conversation, BOB, NOW)).toEqual({
      allowed: false,
      reason: 'first_move',
    });

    store.seed(matchRow({ firstMover: ALICE, firstMessageAt: NOW }));
    expect(await registry.maySend(conversation, BOB, NOW)).toEqual({ allowed: true });
  });

  it('refuses a chat with no match behind it, and a person who is not a party', async () => {
    expect(await gate.maySend(conversation, ALICE, NOW)).toEqual({ allowed: false, reason: null });
    store.seed(matchRow());
    expect(await gate.maySend(conversation, CARA, NOW)).toEqual({ allowed: false, reason: null });
  });

  it('finds the match by the subject when the conversation id is not yet attached', async () => {
    store.seed(matchRow({ conversationId: null }));
    expect(await gate.maySend(conversation, ALICE, NOW)).toEqual({ allowed: true });
  });

  it('a paused match reads dating.mode_off_effects.chatsWritable at the sender’s region', async () => {
    store.seed(matchRow({ pausedAt: NOW }));
    expect(await gate.maySend(conversation, BOB, NOW)).toEqual({
      allowed: false,
      reason: 'mode_off',
    });

    config.set('dating.mode_off_effects', 'region:DE', {
      hiddenFromCandidates: true,
      pauseMatchTimers: true,
      chatsReadable: true,
      chatsWritable: true,
    });
    expect(await gate.maySend(conversation, BOB, NOW)).toEqual({ allowed: true });
    // ALICE has no facts: the global row applies, which forbids writing.
    expect(await gate.maySend(conversation, ALICE, NOW)).toEqual({
      allowed: false,
      reason: 'mode_off',
    });
  });

  it('keeps a snooze pause writable: both people are in Date Mode (P71, "keep chats")', async () => {
    store.seed(matchRow({ pausedAt: NOW }));
    profiles.matchFacts.set(ALICE, {
      userId: ALICE,
      datingEnabled: true,
      gender: 'woman',
      orientations: [],
      openingMoves: 0,
      country: 'DE',
    });
    // The global row still forbids writing while Date Mode is off; this pause is not that.
    expect(await gate.maySend(conversation, BOB, NOW)).toEqual({ allowed: true });
    expect(await gate.maySend(conversation, ALICE, NOW)).toEqual({ allowed: true });
  });

  it('closes an expired and an unmatched match', async () => {
    store.seed(matchRow({ status: 'expired' }));
    expect(await gate.maySend(conversation, ALICE, NOW)).toEqual({
      allowed: false,
      reason: 'expired',
    });
    store.seed(matchRow({ status: 'unmatched', unmatchedBy: BOB, unmatchedAt: NOW }));
    expect(await gate.maySend(conversation, ALICE, NOW)).toEqual({
      allowed: false,
      reason: 'unmatched',
    });
  });

  it('a store that throws is a refusal through the registry, never an allowed send', async () => {
    store.findByConversation = async () => {
      throw new Error('postgres is down');
    };
    expect(await registry.maySend(conversation, ALICE, NOW)).toEqual({
      allowed: false,
      reason: null,
    });
  });
});

describe('afterSent', () => {
  it('records the first move with the conversation, the sender and the instant', async () => {
    await registry.afterSent(conversation, ALICE, NOW);
    expect(recordFirstMove).toHaveBeenCalledWith(CONVERSATION_ID, ALICE, NOW);
  });
});
