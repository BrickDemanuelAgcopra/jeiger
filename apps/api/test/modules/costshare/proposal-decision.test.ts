/**
 * P47 · TASK-047 — the counter-proposal loop (`CS-6`; PDD §8.2, §8.4, §17, §21).
 *
 * The real `NegotiationService` and `ProposalDecisionService` over the
 * cost-share fakes. The three acceptance criteria, each a `describe` below:
 *
 * - **loop to max rounds** — counter → organizer reject repeats, each rejection
 *   re-inviting with a new link, until `event.counter_proposal_max_rounds`,
 *   where the rejection is final and a counter is refused;
 * - **expiry with fake timers** — the `costshare` queue is a `setTimeout` that
 *   runs the real processor, and the clock is advanced: an undecided round
 *   lapses exactly at its window, a decided round's job is a stale no-op, and
 *   an extended event expiry supersedes the job scheduled at send;
 * - **re-validation when the percentage changes** — the rest re-apportioned in
 *   proportion, the shares totalling 100, and everyone whose share moved
 *   re-invited with a fresh link.
 *
 * Plus the guards, the time/venue approval and venue re-verification, the
 * response console, the notifier's calls and the funnel. The database halves
 * are `test/integration/proposal-rounds.integration.test.ts`.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CostShareInput, CostShareScheme } from '@jeiger/contracts';

import { CostShareRejectedError } from '../../../src/modules/costshare/costshare-errors.js';
import { ProposalsController } from '../../../src/modules/costshare/proposals.controller.js';
import { InviteExpiryProcessor } from '../../../src/modules/costshare/negotiation/invite-expiry.processor.js';
import { EventResponsesService } from '../../../src/modules/costshare/responses/event-responses.service.js';
import {
  ACTOR,
  EVENT,
  GUEST_USER,
  harness,
  OUTSIDER,
  participant,
  PARTICIPANT_A,
  PARTICIPANT_B,
  PARTICIPANT_C,
  published,
  snapshot,
  VENUE,
  type Harness,
} from './support/costshare-fakes.js';

const NOW = new Date('2026-09-20T12:00:00.000Z');
const HOUR = 3_600_000;
const FUTURE = new Date('2026-10-05T19:00:00.000Z');

let h: Harness;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(NOW);
  h = harness();
});

afterEach(() => {
  vi.useRealTimers();
});

async function refusal(run: () => Promise<unknown>): Promise<CostShareRejectedError> {
  try {
    await run();
  } catch (error) {
    if (error instanceof CostShareRejectedError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
}

/** A published meetup (or date) with these participants, terms set and sent. */
async function sent(
  ids: readonly string[],
  scheme: CostShareScheme,
  options: { readonly eventType?: 'meetup' | 'date'; readonly shares?: CostShareInput[] } = {},
): Promise<void> {
  const eventType = options.eventType ?? 'meetup';
  h.port.seed(
    snapshot({
      type: eventType,
      participants: ids.map((id) => participant(id, { name: `Guest ${id.slice(-3)}` })),
    }),
  );
  await h.service.setTerms(ACTOR, EVENT, {
    eventType,
    scheme,
    ...(options.shares === undefined ? {} : { shares: options.shares }),
  });
  await h.service.send(ACTOR, EVENT, { eventType });
}

async function counter(
  participantId: string,
  fields: { pct?: number; startsAt?: Date; venueId?: string },
): Promise<string> {
  const outcome = await h.service.respond(participantId, {
    action: 'counter',
    pct: fields.pct ?? null,
    startsAt: fields.startsAt ?? null,
    venueId: fields.venueId ?? null,
  });
  if (outcome.roundId === null) throw new Error('no round opened');
  return outcome.roundId;
}

const decide = async (roundId: string, kind: 'approve' | 'reject', eventType = 'meetup' as const) =>
  h.decisions.decide(ACTOR, EVENT, roundId, kind, { eventType });

const statusOf = (id: string) => h.port.get().participants.find((row) => row.id === id)?.status;
const hashOf = (id: string) => h.port.tokenHashes.get(id);
const funnelSteps = () => h.funnel.record.mock.calls.map((call) => call[0] as string);

/** The last invitations handed to the dispatcher, by participant id. */
function lastIssued(): string[] {
  const calls = h.dispatcher.dispatch.mock.calls;
  const issued = calls.at(-1)?.[2] as { participantId: string }[] | undefined;
  return (issued ?? []).map((row) => row.participantId);
}

/*
 * ------------------------------------------------------ loop to max rounds
 */

describe('the renegotiation loop runs to event.counter_proposal_max_rounds (CS-6, PDD §8.2)', () => {
  it('re-invites after each rejection with a new link, and ends Rejected in the last round', async () => {
    await sent([PARTICIPANT_A], 'EQUAL');
    expect(h.port.get().maxRounds).toBe(3);
    const hashes = [hashOf(PARTICIPANT_A)];

    for (const round of [1, 2, 3]) {
      // oxlint-disable-next-line no-await-in-loop
      const roundId = await counter(PARTICIPANT_A, { pct: 30 });
      expect(statusOf(PARTICIPANT_A)).toBe('CounterProposed');
      expect(h.store.rounds.at(-1)).toMatchObject({ roundNo: round, status: 'pending' });

      // oxlint-disable-next-line no-await-in-loop
      const result = await decide(roundId, 'reject');
      expect(h.store.rounds.at(-1)).toMatchObject({
        status: 'rejected',
        decidedBy: ACTOR.userId,
        decidedAt: NOW,
      });

      if (round < 3) {
        expect(result).toMatchObject({ participantStatus: 'Invited', state: 'Sent' });
        // A new single-use link replaces the spent one, and it is what was dispatched.
        expect(hashOf(PARTICIPANT_A)).not.toBe(hashes.at(-1));
        expect(h.port.get().participants[0]?.inviteTokenUsedAt).toBeNull();
        expect(lastIssued()).toEqual([PARTICIPANT_A]);
        expect(h.notifier.decided).toHaveBeenLastCalledWith(
          expect.objectContaining({ outcome: 'rejected_new_round', participantId: PARTICIPANT_A }),
        );
        hashes.push(hashOf(PARTICIPANT_A));
      } else {
        // PDD §8.2 "until max_rounds → Rejected"; the only invitee rejected, so the event cancels.
        expect(result).toMatchObject({ participantStatus: 'Rejected', state: 'Cancelled' });
        expect(h.notifier.decided).toHaveBeenLastCalledWith(
          expect.objectContaining({ outcome: 'rejected_final' }),
        );
      }
    }

    expect(h.store.rounds.map((row) => [row.roundNo, row.status])).toEqual([
      [1, 'rejected'],
      [2, 'rejected'],
      [3, 'rejected'],
    ]);
    expect(
      h.store.transitions
        .filter((row) => row.subject === 'participant')
        .map((row) => `${row.fromState}>${row.toState}:${row.trigger}:${row.actorKind}`),
    ).toEqual([
      'Invited>CounterProposed:counter:participant',
      'CounterProposed>Invited:organizer_reject:organizer',
      'Invited>CounterProposed:counter:participant',
      'CounterProposed>Invited:organizer_reject:organizer',
      'Invited>CounterProposed:counter:participant',
      'CounterProposed>Rejected:organizer_reject:organizer',
    ]);
    expect(funnelSteps().filter((step) => step === 'counter_rejected')).toHaveLength(3);
    expect(funnelSteps()).toContain('cancelled');

    const after = await refusal(() => counter(PARTICIPANT_A, { pct: 40 }));
    expect(after.reason).toBe('illegal_transition');
  });

  it('honours a smaller bound, and refuses a counter once the rounds are used', async () => {
    h.config['event.counter_proposal_max_rounds'] = 2;
    await sent([PARTICIPANT_A, PARTICIPANT_B], 'EQUAL');

    const first = await counter(PARTICIPANT_A, { pct: 40 });
    await decide(first, 'reject');
    const second = await counter(PARTICIPANT_A, { pct: 40 });
    const result = await decide(second, 'reject');

    expect(result.participantStatus).toBe('Rejected');
    // B has not answered, so the event stays Sent (q237).
    expect(result.state).toBe('Sent');
    expect((await refusal(() => counter(PARTICIPANT_A, { pct: 40 }))).reason).toBe(
      'illegal_transition',
    );
  });

  it('approves in a later round: the participant accepts the last proposal', async () => {
    await sent([PARTICIPANT_A], 'EQUAL');
    await decide(await counter(PARTICIPANT_A, { pct: 40 }), 'reject');
    const result = await decide(await counter(PARTICIPANT_A, { pct: 40 }), 'approve');

    expect(result).toMatchObject({ participantStatus: 'Accepted', state: 'Confirmed' });
    expect(published(h.bus)).toContain('event.confirmed');
    expect(funnelSteps()).toEqual(expect.arrayContaining(['counter_approved', 'confirmed']));
  });
});

/*
 * ------------------------------------------- re-validation when pct changes
 */

describe('an approved percentage re-validates the apportionment (CS-6)', () => {
  it('re-apportions the rest in proportion and re-invites everybody whose share moved', async () => {
    await sent([PARTICIPANT_A, PARTICIPANT_B, PARTICIPANT_C], 'EQUAL');
    // Four parties at 25 each.
    expect(h.port.get().participants.map((row) => row.sharePct)).toEqual([25, 25, 25]);
    await h.service.respond(PARTICIPANT_B, { action: 'approve' });
    const bHash = hashOf(PARTICIPANT_B);
    const cHash = hashOf(PARTICIPANT_C);

    const roundId = await counter(PARTICIPANT_A, { pct: 10 });
    const result = await decide(roundId, 'approve');

    // 90 points over the organizer, B and C, who held 25 each → 30 each.
    const event = h.port.get();
    expect(h.store.terms.get(EVENT)).toMatchObject({
      schemeCode: 'CUSTOM',
      organizerSharePct: 30,
      customShares: [
        { party: 'organizer', pct: 30 },
        { party: PARTICIPANT_A, pct: 10 },
        { party: PARTICIPANT_B, pct: 30 },
        { party: PARTICIPANT_C, pct: 30 },
      ],
    });
    expect(event.costSchemeId).toBe(h.store.scheme('meetup', 'CUSTOM').id);
    expect(event.participants.map((row) => row.sharePct)).toEqual([10, 30, 30]);

    // B had accepted 25%: that acceptance is not one of 30% — back to Invited, new link.
    expect(result.reinvitedParticipantIds.toSorted()).toEqual(
      [PARTICIPANT_B, PARTICIPANT_C].toSorted(),
    );
    expect(statusOf(PARTICIPANT_A)).toBe('Accepted');
    expect(statusOf(PARTICIPANT_B)).toBe('Invited');
    expect(statusOf(PARTICIPANT_C)).toBe('Invited');
    expect(hashOf(PARTICIPANT_B)).not.toBe(bHash);
    expect(hashOf(PARTICIPANT_C)).not.toBe(cHash);
    expect(await h.port.participantByInviteToken(EVENT, bHash ?? '')).toBeUndefined();
    expect(lastIssued().toSorted()).toEqual([PARTICIPANT_B, PARTICIPANT_C].toSorted());
    expect(
      h.store.transitions
        .filter((row) => row.trigger === 'terms_changed')
        .map((row) => row.participantId),
    ).toEqual([PARTICIPANT_B]);

    // The table the re-invitation carries adds up, to the percent and to the cent.
    const view = await h.service.viewForParticipant(EVENT);
    expect(view.rows.reduce((sum, row) => sum + (row.pct ?? 0), 0)).toBe(100);
    expect(view.rows.reduce((sum, row) => sum + (row.amountMinor ?? 0), 0)).toBe(
      view.estimate.effectiveMinor,
    );
    expect(view.errors).toEqual([]);
  });

  it('moves only the organizer under Organizer covers all, and re-invites nobody', async () => {
    await sent([PARTICIPANT_A, PARTICIPANT_B], 'ORGANIZER_ALL');
    await h.service.respond(PARTICIPANT_B, { action: 'approve' });
    const dispatched = h.dispatcher.dispatch.mock.calls.length;

    const result = await decide(await counter(PARTICIPANT_A, { pct: 20 }), 'approve');

    expect(result.reinvitedParticipantIds).toEqual([]);
    expect(h.store.terms.get(EVENT)?.organizerSharePct).toBe(80);
    expect(h.port.get().participants.map((row) => row.sharePct)).toEqual([20, 0]);
    expect(statusOf(PARTICIPANT_B)).toBe('Accepted');
    expect(h.dispatcher.dispatch.mock.calls.length).toBe(dispatched);
    expect(result.state).toBe('Confirmed');
  });

  it('confirms a 50-50 Date Event at the negotiated split', async () => {
    await sent([PARTICIPANT_A], 'FIFTY_FIFTY', { eventType: 'date' });
    const roundId = await counter(PARTICIPANT_A, { pct: 30 });

    const result = await h.decisions.decide(ACTOR, EVENT, roundId, 'approve', {
      eventType: 'date',
    });

    expect(result).toMatchObject({ participantStatus: 'Accepted', state: 'Confirmed' });
    expect(h.store.terms.get(EVENT)).toMatchObject({ schemeCode: 'CUSTOM', organizerSharePct: 70 });
    expect(published(h.bus)).toContain('event.confirmed');
  });

  it('writes nothing when the round was already decided by a concurrent decision', async () => {
    await sent([PARTICIPANT_A, PARTICIPANT_B], 'EQUAL');
    const roundId = await counter(PARTICIPANT_A, { pct: 20 });
    h.port.onLock = () => {
      // The other decision commits between this one's reads and its lock.
      const index = h.store.rounds.findIndex((row) => row.id === roundId);
      h.store.rounds[index] = { ...h.store.rounds[index]!, status: 'approved', decidedAt: NOW };
    };
    const before = structuredClone(h.port.get().participants);

    const error = await refusal(() => decide(roundId, 'approve'));

    expect(error.reason).toBe('illegal_transition');
    expect(h.port.get().participants).toEqual(before);
  });
});

/*
 * ------------------------------------------------------ time, venue, gates
 */

describe('an approved time or venue updates the event (CS-6, PDD §8.4)', () => {
  it('writes the time and venue, announces event.updated and tells the other accepted participants', async () => {
    await sent([PARTICIPANT_A, PARTICIPANT_B], 'EQUAL');
    await h.service.respond(PARTICIPANT_B, { action: 'approve' });

    await decide(await counter(PARTICIPANT_A, { startsAt: FUTURE, venueId: VENUE }), 'approve');

    expect(h.port.get()).toMatchObject({ startsAt: FUTURE, venueBusinessId: VENUE });
    expect(h.port.announcements).toEqual([
      { eventId: EVENT, actorId: ACTOR.userId, reverifyVenue: false },
    ]);
    // No share moved, so B keeps the acceptance and is told of the change.
    expect(statusOf(PARTICIPANT_B)).toBe('Accepted');
    expect(h.notifier.decided).toHaveBeenLastCalledWith(
      expect.objectContaining({ outcome: 'approved', scheduleChangedFor: [PARTICIPANT_B] }),
    );
  });

  it('asks the new venue at once when event.counter.auto_reverify_venue is on', async () => {
    h.config['event.counter.auto_reverify_venue'] = true;
    await sent([PARTICIPANT_A, PARTICIPANT_B], 'EQUAL');
    await decide(await counter(PARTICIPANT_A, { venueId: VENUE }), 'approve');
    expect(h.port.announcements).toEqual([
      { eventId: EVENT, actorId: ACTOR.userId, reverifyVenue: true },
    ]);

    // A time-only change announces the new slot but never re-verifies the venue.
    await decide(await counter(PARTICIPANT_B, { startsAt: FUTURE }), 'approve');
    expect(h.port.announcements.at(-1)).toEqual({
      eventId: EVENT,
      actorId: ACTOR.userId,
      reverifyVenue: false,
    });
  });

  it('refuses a venue the organizer may not book, and leaves the round pending', async () => {
    await sent([PARTICIPANT_A], 'EQUAL');
    const roundId = await counter(PARTICIPANT_A, { venueId: VENUE });
    h.denied.set('venue.book', { allowed: false, reason: 'plan', upgradePath: 'plus' } as never);

    const error = await refusal(() => decide(roundId, 'approve'));

    expect(error.reason).toBe('capability');
    expect(error.details).toMatchObject({ featureKey: 'venue.book', reason: 'plan' });
    expect(h.store.rounds[0]?.status).toBe('pending');
    expect(h.port.get().venueBusinessId).toBeNull();
    // Rejecting it needs no venue capability.
    expect((await decide(roundId, 'reject')).participantStatus).toBe('Invited');
  });

  it('refuses a venue that stopped being bookable and a time that has passed', async () => {
    await sent([PARTICIPANT_A], 'EQUAL');
    const roundId = await counter(PARTICIPANT_A, { venueId: VENUE, startsAt: FUTURE });
    h.venues.set(VENUE, { bookable: false, categoryIds: [] });
    expect((await refusal(() => decide(roundId, 'approve'))).details?.errors?.[0]?.code).toBe(
      'venue_unavailable',
    );

    h.venues.set(VENUE, { bookable: true, categoryIds: [] });
    vi.setSystemTime(new Date(FUTURE.getTime() + HOUR));
    h.port.seed({ ...h.port.get(), inviteExpiresAt: new Date(FUTURE.getTime() + 10 * HOUR) });
    const round = h.store.rounds[0]!;
    h.store.rounds[0] = { ...round, expiresAt: new Date(FUTURE.getTime() + 10 * HOUR) };
    expect((await refusal(() => decide(roundId, 'approve'))).details?.errors?.[0]?.code).toBe(
      'not_in_future',
    );
  });
});

describe('who may decide, and when', () => {
  it('is a 404 for somebody who cannot edit the event, and for a round of another event', async () => {
    await sent([PARTICIPANT_A], 'EQUAL');
    const roundId = await counter(PARTICIPANT_A, { pct: 30 });

    const outsider = { ...ACTOR, userId: OUTSIDER };
    expect(
      (
        await refusal(() =>
          h.decisions.decide(outsider, EVENT, roundId, 'approve', { eventType: 'meetup' }),
        )
      ).reason,
    ).toBe('not_found');
    const index = h.store.rounds.findIndex((row) => row.id === roundId);
    h.store.rounds[index] = {
      ...h.store.rounds[index]!,
      eventId: 'eeeeeeee-0000-4000-8000-0000000000ff',
    };
    expect((await refusal(() => decide(roundId, 'approve'))).reason).toBe('not_found');
  });

  it('refuses a body naming the wrong kind, a decided round and an expired negotiation', async () => {
    await sent([PARTICIPANT_A, PARTICIPANT_B], 'EQUAL');
    const roundId = await counter(PARTICIPANT_A, { pct: 30 });

    expect(
      (
        await refusal(() =>
          h.decisions.decide(ACTOR, EVENT, roundId, 'approve', { eventType: 'date' }),
        )
      ).reason,
    ).toBe('invalid');

    await decide(roundId, 'approve');
    expect((await refusal(() => decide(roundId, 'reject'))).reason).toBe('illegal_transition');

    const next = await counter(PARTICIPANT_B, { pct: 20 });
    vi.setSystemTime(new Date(NOW.getTime() + 200 * HOUR));
    expect((await refusal(() => decide(next, 'approve'))).reason).toBe('invitation_expired');
  });
});

/*
 * -------------------------------------------------- expiry with fake timers
 */

describe('expiry, driven by a fake clock through the real processor (CS-6, CS-7)', () => {
  /** The `costshare` queue as BullMQ would run it: each job after its delay, by name. */
  function runQueueOnTimers(): void {
    const processor = new InviteExpiryProcessor({} as never, h.service, h.decisions);
    const handle = (
      processor as unknown as { handle: (job: unknown) => Promise<void> }
    ).handle.bind(processor);
    h.queues.add.mockImplementation(
      async (_queue: string, name: string, data: unknown, options: { delay: number }) => {
        setTimeout(() => void handle({ name, data }), options.delay);
        return { id: `${name}` };
      },
    );
  }

  it('lapses an undecided round exactly at its window: Rejected, both sides told', async () => {
    runQueueOnTimers();
    await sent([PARTICIPANT_A], 'EQUAL');
    await vi.advanceTimersByTimeAsync(10 * HOUR);
    const roundId = await counter(PARTICIPANT_A, { pct: 30 });

    const round = h.store.rounds[0]!;
    expect(round.expiresAt).toEqual(new Date(NOW.getTime() + 82 * HOUR));
    // The counter opened a 72-hour window, so the event's expiry moved out to meet it.
    expect(h.port.get().inviteExpiresAt).toEqual(new Date(NOW.getTime() + 82 * HOUR));

    // The job scheduled at send (T+72h) finds a different expiry and does nothing.
    await vi.advanceTimersByTimeAsync(63 * HOUR);
    expect(h.port.get().state).toBe('Sent');
    expect(h.store.rounds[0]?.status).toBe('pending');

    await vi.advanceTimersByTimeAsync(8 * HOUR + 59 * 60_000);
    expect(h.store.rounds[0]?.status).toBe('pending');

    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.store.rounds[0]).toMatchObject({ status: 'expired', decidedBy: null });
    expect(statusOf(PARTICIPANT_A)).toBe('Rejected');
    expect(h.port.get().state).toBe('Cancelled');
    expect(h.notifier.roundExpired).toHaveBeenCalledWith(
      expect.objectContaining({ roundId, participantId: PARTICIPANT_A, state: 'Cancelled' }),
    );
    expect(h.store.transitions.find((row) => row.trigger === 'round_expired')).toMatchObject({
      fromState: 'CounterProposed',
      toState: 'Rejected',
      actorKind: 'system',
    });
    expect(funnelSteps()).toEqual(expect.arrayContaining(['round_expired', 'cancelled']));
  });

  it("makes a decided round's job a no-op, and expires the event at its extended expiry", async () => {
    runQueueOnTimers();
    await sent([PARTICIPANT_A, PARTICIPANT_B], 'EQUAL');
    await h.service.respond(PARTICIPANT_B, { action: 'approve' });
    const roundId = await counter(PARTICIPANT_A, { pct: 30 });

    await vi.advanceTimersByTimeAsync(24 * HOUR);
    await decide(roundId, 'reject');
    // The rejection re-invited A with a fresh 72-hour window from now (T+24h).
    expect(h.port.get().inviteExpiresAt).toEqual(new Date(NOW.getTime() + 96 * HOUR));

    // T+72h: the round's own job fires and finds it rejected.
    await vi.advanceTimersByTimeAsync(49 * HOUR);
    expect(h.store.rounds[0]?.status).toBe('rejected');
    expect(statusOf(PARTICIPANT_A)).toBe('Invited');
    expect(h.port.get().state).toBe('PartiallyAccepted');

    // T+96h: A never answered the new round; the negotiation expires.
    await vi.advanceTimersByTimeAsync(24 * HOUR);
    expect(h.port.get().state).toBe('Expired');
    expect(h.notifier.eventExpired).toHaveBeenCalledTimes(1);
    expect(funnelSteps()).toContain('expired');
  });

  it('lapses a due round before expiring the event, whichever job runs first', async () => {
    await sent([PARTICIPANT_A, PARTICIPANT_B], 'EQUAL');
    await counter(PARTICIPANT_A, { pct: 30 });
    await counter(PARTICIPANT_B, { pct: 20 });
    const expiresAt = h.port.get().inviteExpiresAt!;
    // A's window is still open at the event's expiry (e.g. a longer window
    // configured later); B's is due at the same instant as the event.
    h.store.rounds[0] = { ...h.store.rounds[0]!, expiresAt: new Date(expiresAt.getTime() + HOUR) };
    vi.setSystemTime(expiresAt);

    expect(await h.service.expire({ eventId: EVENT, expiresAt: expiresAt.toISOString() })).toBe(
      true,
    );

    // B's round lapsed exactly as its own job would have lapsed it…
    expect(h.store.rounds[1]).toMatchObject({ status: 'expired', decidedBy: null });
    expect(statusOf(PARTICIPANT_B)).toBe('Rejected');
    // …and A's, still open, closed with the event; A keeps the status (q235).
    expect(h.store.rounds[0]).toMatchObject({ status: 'expired', decidedBy: null });
    expect(statusOf(PARTICIPANT_A)).toBe('CounterProposed');
    expect(h.port.get().state).toBe('Expired');
    expect(h.notifier.roundExpired).toHaveBeenCalledTimes(1);
    expect(h.notifier.eventExpired).toHaveBeenCalledTimes(1);

    // The round's own job, arriving second, finds nothing to do.
    expect(
      await h.decisions.expireRound({
        eventId: EVENT,
        roundId: h.store.rounds[1]!.id,
        expiresAt: h.store.rounds[1]!.expiresAt.toISOString(),
      }),
    ).toBe(false);
  });

  it('refuses to decide a round whose window has passed, before its job has run', async () => {
    await sent([PARTICIPANT_A, PARTICIPANT_B], 'EQUAL');
    await counter(PARTICIPANT_B, { pct: 20 });
    const roundId = await counter(PARTICIPANT_A, { pct: 30 });
    h.store.rounds[1] = { ...h.store.rounds[1]!, expiresAt: new Date(NOW.getTime() + HOUR) };
    vi.setSystemTime(new Date(NOW.getTime() + HOUR));

    const error = await refusal(() => decide(roundId, 'approve'));

    expect(error.reason).toBe('invitation_expired');
    expect(h.store.rounds[1]?.status).toBe('pending');
    expect(statusOf(PARTICIPANT_A)).toBe('CounterProposed');
  });

  it('ignores a round job whose window moved or has not passed', async () => {
    await sent([PARTICIPANT_A], 'EQUAL');
    const roundId = await counter(PARTICIPANT_A, { pct: 30 });
    const expiresAt = h.store.rounds[0]!.expiresAt.toISOString();

    expect(await h.decisions.expireRound({ eventId: EVENT, roundId, expiresAt })).toBe(false);
    vi.setSystemTime(new Date(Date.parse(expiresAt) + 1));
    expect(
      await h.decisions.expireRound({ eventId: EVENT, roundId, expiresAt: NOW.toISOString() }),
    ).toBe(false);
    expect(h.store.rounds[0]?.status).toBe('pending');
    expect(await h.decisions.expireRound({ eventId: EVENT, roundId, expiresAt })).toBe(true);
  });
});

/*
 * ------------------------------------------------------- console and funnel
 */

describe('the organizer response console (GET /events/:eventId/responses)', () => {
  it('shows each participant, their rounds and the one pending decision', async () => {
    await sent([PARTICIPANT_A, PARTICIPANT_B, PARTICIPANT_C], 'EQUAL');
    await h.service.respond(PARTICIPANT_B, { action: 'approve' });
    await h.service.respond(PARTICIPANT_C, { action: 'reject' });
    const first = await counter(PARTICIPANT_A, { pct: 20, venueId: VENUE });
    await decide(first, 'reject');
    const second = await counter(PARTICIPANT_A, { pct: 20 });

    const content = { venueOf: async (id: string) => ({ id, name: 'Weinbar' }) };
    const service = new EventResponsesService(h.port, h.store as never, content as never);
    const view = await service.view(ACTOR.userId, EVENT);

    expect(view.counts).toEqual({ Invited: 0, Accepted: 1, Rejected: 1, CounterProposed: 1 });
    expect(view.maxRounds).toBe(3);
    const a = view.participants.find((row) => row.participantId === PARTICIPANT_A);
    expect(a).toMatchObject({ status: 'CounterProposed', roundsUsed: 2, pendingRoundId: second });
    expect(
      a?.rounds.map((round) => [round.roundNo, round.status, round.proposedVenue?.name ?? null]),
    ).toEqual([
      [1, 'rejected', 'Weinbar'],
      [2, 'pending', null],
    ]);
    expect(view.participants.find((row) => row.participantId === PARTICIPANT_B)?.linkOpen).toBe(
      false,
    );
    expect(JSON.stringify(view)).not.toContain(ACTOR.userId);

    const controller = new ProposalsController(h.decisions, service, {} as never);
    expect((await controller.view({ id: ACTOR.userId } as never, { eventId: EVENT })).eventId).toBe(
      EVENT,
    );
  });

  it('is a 404 for a participant or anybody else', async () => {
    await sent([PARTICIPANT_A], 'EQUAL');
    const service = new EventResponsesService(h.port, h.store as never, {} as never);
    for (const userId of [GUEST_USER, OUTSIDER]) {
      // oxlint-disable-next-line no-await-in-loop
      expect((await refusal(() => service.view(userId, EVENT))).reason).toBe('not_found');
    }
  });
});

describe('the Event funnel (PDD §17)', () => {
  it('records sent → accepted → counter → approved → confirmed with the kind', async () => {
    await sent([PARTICIPANT_A, PARTICIPANT_B], 'EQUAL');
    await h.service.respond(PARTICIPANT_B, { action: 'approve' });
    await decide(await counter(PARTICIPANT_A, { startsAt: FUTURE }), 'approve');

    expect(funnelSteps()).toEqual([
      'sent',
      'accepted',
      'counter_proposed',
      'counter_approved',
      'confirmed',
    ]);
    for (const call of h.funnel.record.mock.calls) {
      expect(call[1]).toMatchObject({ eventId: EVENT, eventType: 'meetup' });
    }
  });
});

describe('ProposalsController', () => {
  it('delegates both decisions with the entitlement context of the request', async () => {
    await sent([PARTICIPANT_A], 'EQUAL');
    const controller = new ProposalsController(h.decisions, {} as never, {} as never);
    const principal = { id: ACTOR.userId } as never;
    const request = { user: { id: ACTOR.userId }, geo: { country: 'DE' } } as never;
    const roundId = await counter(PARTICIPANT_A, { pct: 30 });

    const rejected = await controller.reject(
      principal,
      request,
      { eventId: EVENT, roundId },
      { eventType: 'meetup' },
    );
    expect(rejected.participantStatus).toBe('Invited');

    const next = await counter(PARTICIPANT_A, { pct: 30 });
    const approved = await controller.approve(
      principal,
      request,
      { eventId: EVENT, roundId: next },
      { eventType: 'meetup' },
    );
    expect(approved.roundStatus).toBe('approved');
    await expect(
      controller.approve(
        principal,
        request,
        { eventId: EVENT, roundId: next },
        { eventType: 'meetup' },
      ),
    ).rejects.toMatchObject({ status: 409 });
  });
});
