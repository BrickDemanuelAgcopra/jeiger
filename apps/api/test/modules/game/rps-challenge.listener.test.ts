/**
 * `RpsChallengeListener` — PDD §9.1's "invitee Accept via form ─▶ game.created"
 * (`RPS-1`; P61 · TASK-061, ADR-069).
 *
 * The listener re-asks everything it acts on (a message can arrive long after
 * it was published), creates the game for exactly the organizer and the one
 * accepted invitee, and — unlike a notification listener — lets a failure
 * propagate so the event bus redelivers it.
 */

import { describe, expect, it, vi } from 'vitest';
import type { DomainEventEnvelope } from '@jeiger/contracts';

import { RpsChallengeListener } from '../../../src/modules/game/challenge/rps-challenge.listener.js';
import type {
  NegotiationParticipant,
  NegotiationSnapshot,
} from '../../../src/modules/event/negotiation/event-negotiation.port.js';

const EVENT = 'eeeeeeee-0000-4000-8000-00000000e061';
const ORGANIZER = 'aaaaaaaa-0000-4000-8000-00000000a061';
const GUEST = 'aaaaaaaa-0000-4000-8000-00000000a062';
const PARTICIPANT = '99999999-0000-4000-8000-000000000061';

function invitee(overrides: Partial<NegotiationParticipant> = {}): NegotiationParticipant {
  return {
    id: PARTICIPANT,
    userId: GUEST,
    name: 'Ana',
    status: 'Accepted',
    sharePct: null,
    respondedAt: new Date(),
    hasInviteToken: true,
    inviteTokenUsedAt: new Date(),
    ...overrides,
  };
}

function snapshot(overrides: Partial<NegotiationSnapshot> = {}): NegotiationSnapshot {
  return {
    eventId: EVENT,
    type: 'date',
    status: 'published',
    state: 'PartiallyAccepted',
    organizerUserId: ORGANIZER,
    participants: [invitee()],
    ...overrides,
  } as NegotiationSnapshot;
}

function envelope(payload: Record<string, unknown>): DomainEventEnvelope {
  return {
    id: 'env-61',
    name: 'event.participant.responded',
    subject: { type: 'event', id: EVENT },
    payload: { eventId: EVENT, participantId: PARTICIPANT, ...payload },
  } as DomainEventEnvelope;
}

function build(options: { event?: NegotiationSnapshot; awaitsGame?: boolean } = {}) {
  const games = { create: vi.fn(async () => ({ id: 'game-61' })) };
  const binding = { awaitsGame: vi.fn(async () => options.awaitsGame ?? true) };
  const events = { snapshot: vi.fn(async () => options.event ?? snapshot()) };
  const listener = new RpsChallengeListener(games as never, binding as never, events as never);
  return { listener, games, binding, events };
}

describe('RpsChallengeListener', () => {
  it('turns an accepted challenge into a game between the organizer and the invitee', async () => {
    const { listener, games, binding } = build();
    await expect(listener.handle(envelope({ status: 'Accepted' }))).resolves.toEqual({
      gameId: 'game-61',
    });
    expect(binding.awaitsGame).toHaveBeenCalledWith(EVENT);
    expect(games.create).toHaveBeenCalledWith({
      eventId: EVENT,
      challengerId: ORGANIZER,
      challengeeId: GUEST,
    });
  });

  it('is what the @OnDomainEvent handler runs', async () => {
    const { listener, games } = build();
    await listener.onResponded(envelope({ status: 'Accepted' }));
    expect(games.create).toHaveBeenCalledTimes(1);
  });

  it.each(['Rejected', 'CounterProposed', 'Invited', undefined])(
    'ignores an answer that is not an acceptance (%s), without asking anything',
    async (status) => {
      const { listener, games, binding } = build();
      await expect(listener.handle(envelope({ status }))).resolves.toEqual({
        skipped: 'not_accepted',
      });
      expect(binding.awaitsGame).not.toHaveBeenCalled();
      expect(games.create).not.toHaveBeenCalled();
    },
  );

  it('ignores an acceptance under any scheme a game does not decide', async () => {
    const { listener, games, events } = build({ awaitsGame: false });
    await expect(listener.handle(envelope({ status: 'Accepted' }))).resolves.toEqual({
      skipped: 'not_a_challenge',
    });
    expect(events.snapshot).not.toHaveBeenCalled();
    expect(games.create).not.toHaveBeenCalled();
  });

  it.each([
    ['a cancelled event', snapshot({ state: 'Cancelled' })],
    ['an expired event', snapshot({ state: 'Expired' })],
    ['a still-sent event', snapshot({ state: 'Sent' })],
    ['a Meetup Event', snapshot({ type: 'meetup' })],
  ])('never grows a game on %s', async (_label, event) => {
    const { listener, games } = build({ event });
    await expect(listener.handle(envelope({ status: 'Accepted' }))).resolves.toEqual({
      skipped: 'not_waiting',
    });
    expect(games.create).not.toHaveBeenCalled();
  });

  it.each([
    ['an invitee with no account', snapshot({ participants: [invitee({ userId: null })] })],
    ['an organizer whose account is gone', snapshot({ organizerUserId: null })],
    [
      'two invitees',
      snapshot({
        participants: [
          invitee(),
          invitee({ id: 'other', userId: 'aaaaaaaa-0000-4000-8000-0000000000ff' }),
        ],
      }),
    ],
    [
      'an invitee who has not accepted',
      snapshot({ participants: [invitee({ status: 'Invited' })] }),
    ],
  ])('refuses %s, loudly, rather than guess the seats', async (_label, event) => {
    const { listener, games } = build({ event });
    await expect(listener.handle(envelope({ status: 'Accepted' }))).resolves.toEqual({
      skipped: 'not_two_accounts',
    });
    expect(games.create).not.toHaveBeenCalled();
  });

  it('ignores an envelope that names no event', async () => {
    const { listener } = build();
    await expect(
      listener.handle({
        ...envelope({ status: 'Accepted' }),
        subject: { type: 'group', id: EVENT },
        payload: { status: 'Accepted' },
      } as DomainEventEnvelope),
    ).resolves.toEqual({ skipped: 'no_event' });
  });

  it('rethrows when the game cannot be made, so the bus redelivers it', async () => {
    const { listener, games } = build();
    games.create.mockRejectedValueOnce(new Error('database down'));
    await expect(listener.onResponded(envelope({ status: 'Accepted' }))).rejects.toThrow(
      'database down',
    );
  });
});
