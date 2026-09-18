/**
 * The three listeners (P67): `dating.swiped` → a match (every skip named,
 * a failed create rethrown so the envelope is redelivered), `message.sent` →
 * the first move (the at-least-once backstop), `user.mode_changed` → pause
 * and resume.
 */

import { describe, expect, it, vi } from 'vitest';
import type { DomainEventEnvelope } from '@jeiger/contracts';

import { MatchCreatedListener } from '../../../src/modules/dating/matches/match-created.listener.js';
import { MatchFirstMoveListener } from '../../../src/modules/dating/matches/match-first-move.listener.js';
import { MatchModeListener } from '../../../src/modules/dating/matches/match-mode.listener.js';
import { ALICE, BOB } from './support/dating-fakes.js';
import { matchRow } from './support/match-fakes.js';

const envelope = (name: DomainEventEnvelope['name'], payload: unknown): DomainEventEnvelope => ({
  id: '12345678-0000-4000-8000-000000000001',
  version: 1,
  occurredAt: '2026-09-17T12:00:00.000Z',
  actor: { type: 'user', id: ALICE },
  subject: { type: 'user', id: BOB },
  name,
  payload,
});

function buildCreated(outcome: unknown = { match: matchRow(), created: true }) {
  const create = vi.fn(async () => outcome);
  const listener = new MatchCreatedListener({ createFromMutualLike: create } as never);
  return { listener, create };
}

describe('MatchCreatedListener (dating.swiped)', () => {
  it('creates a match for a mutual like and reports the id', async () => {
    const { listener, create } = buildCreated();
    const result = await listener.handle(
      envelope('dating.swiped', { actorId: ALICE, targetId: BOB, action: 'like', mutual: true }),
    );
    expect(result).toEqual({ matchId: matchRow().id, created: true });
    expect(create).toHaveBeenCalledWith(ALICE, BOB);
  });

  it.each([
    ['a pass', { actorId: ALICE, targetId: BOB, action: 'pass', mutual: false }, 'not_a_like'],
    [
      'a backtrack',
      { actorId: ALICE, targetId: BOB, action: 'backtrack', mutual: false },
      'not_a_like',
    ],
    [
      'a like nobody returned yet',
      { actorId: ALICE, targetId: BOB, action: 'like', mutual: false },
      'not_mutual_yet',
    ],
    ['a malformed payload', { action: 'like', mutual: true }, 'malformed'],
  ])('skips %s without asking the service', async (_label, payload, skipped) => {
    const { listener, create } = buildCreated();
    expect(await listener.handle(envelope('dating.swiped', payload))).toEqual({ skipped });
    expect(create).not.toHaveBeenCalled();
  });

  it('passes the service’s own skip through', async () => {
    const { listener } = buildCreated({ skipped: 'not_mutual' });
    expect(
      await listener.handle(
        envelope('dating.swiped', { actorId: ALICE, targetId: BOB, action: 'like', mutual: true }),
      ),
    ).toEqual({ skipped: 'not_mutual' });
  });

  it('rethrows a failed create, so the envelope is redelivered', async () => {
    const listener = new MatchCreatedListener({
      createFromMutualLike: async () => {
        throw new Error('postgres is down');
      },
    } as never);
    await expect(
      listener.onSwiped(
        envelope('dating.swiped', { actorId: ALICE, targetId: BOB, action: 'like', mutual: true }),
      ),
    ).rejects.toThrow(/postgres is down/u);
  });
});

describe('MatchFirstMoveListener (message.sent)', () => {
  it('records the first move for a match chat, from the envelope’s instant', async () => {
    const record = vi.fn(async () => true);
    const listener = new MatchFirstMoveListener({ recordFirstMove: record } as never);
    expect(
      await listener.handle(
        envelope('message.sent', { conversationId: 'c1', kind: 'match', senderId: ALICE }),
      ),
    ).toBe('recorded');
    expect(record).toHaveBeenCalledWith('c1', ALICE, new Date('2026-09-17T12:00:00.000Z'));
  });

  it('answers already when the hook got there first, and ignores every other kind', async () => {
    const record = vi.fn(async () => false);
    const listener = new MatchFirstMoveListener({ recordFirstMove: record } as never);
    expect(
      await listener.handle(
        envelope('message.sent', { conversationId: 'c1', kind: 'match', senderId: ALICE }),
      ),
    ).toBe('already');
    expect(
      await listener.handle(
        envelope('message.sent', { conversationId: 'c1', kind: 'direct', senderId: ALICE }),
      ),
    ).toBe('not_a_match');
    expect(record).toHaveBeenCalledTimes(1);
  });

  it('does not count a verification request or a system line as a move (P71)', async () => {
    const record = vi.fn(async () => true);
    const listener = new MatchFirstMoveListener({ recordFirstMove: record } as never);
    for (const messageKind of ['verification_request', 'system']) {
      expect(
        // oxlint-disable-next-line no-await-in-loop -- two envelopes, asserted in order.
        await listener.handle(
          envelope('message.sent', {
            conversationId: 'c1',
            kind: 'match',
            messageKind,
            senderId: ALICE,
          }),
        ),
      ).toBe('not_a_match');
    }
    // A GIF is a move.
    expect(
      await listener.handle(
        envelope('message.sent', {
          conversationId: 'c1',
          kind: 'match',
          messageKind: 'gif',
          senderId: ALICE,
        }),
      ),
    ).toBe('recorded');
    expect(record).toHaveBeenCalledTimes(1);
  });
});

function buildMode() {
  const pauseFor = vi.fn(async () => 2);
  const resumeFor = vi.fn(async () => 1);
  const listener = new MatchModeListener({ pauseFor, resumeFor } as never);
  return { listener, pauseFor, resumeFor };
}

describe('MatchModeListener (user.mode_changed)', () => {
  it('pauses on off and resumes on on, at the instant the toggle happened', async () => {
    const { listener, pauseFor, resumeFor } = buildMode();
    const changedAt = '2026-09-17T11:00:00.000Z';
    expect(
      await listener.handle(
        envelope('user.mode_changed', { userId: ALICE, mode: 'dating', enabled: false, changedAt }),
      ),
    ).toEqual({ paused: 2 });
    expect(pauseFor).toHaveBeenCalledWith(ALICE, new Date(changedAt));

    expect(
      await listener.handle(
        envelope('user.mode_changed', { userId: ALICE, mode: 'dating', enabled: true, changedAt }),
      ),
    ).toEqual({ resumed: 1 });
    expect(resumeFor).toHaveBeenCalledWith(ALICE, new Date(changedAt));
  });

  it('ignores another mode and a malformed payload', async () => {
    const { listener, pauseFor, resumeFor } = buildMode();
    expect(
      await listener.handle(
        envelope('user.mode_changed', { userId: ALICE, mode: 'travel', enabled: false }),
      ),
    ).toEqual({ skipped: 'not_dating' });
    expect(await listener.handle(envelope('user.mode_changed', { mode: 'dating' }))).toEqual({
      skipped: 'malformed',
    });
    expect(pauseFor).not.toHaveBeenCalled();
    expect(resumeFor).not.toHaveBeenCalled();
  });
});
