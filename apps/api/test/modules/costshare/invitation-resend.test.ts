/**
 * P53 · TASK-053 — the organizer's re-send (`CS-4`, `CS-6`; PDD §8.4; PRD §12
 * q242, q312).
 *
 * The real `NegotiationService` sends; `InvitationResendService` then re-sends
 * over the same cost-share fakes. What must hold:
 *
 * - a participant still `Invited` gets a **new** link whose hash replaces the
 *   old one (so a leaked link dies), handed to the dispatcher after the write;
 * - the window does not move, no transition is logged, no status changes;
 * - everybody who cannot answer now is refused in the negotiation's own
 *   vocabulary — 404 for a stranger, 409 for an answered participant or a
 *   terminal event, 410 once expired — and a wrong kind is a field error.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CostShareRejectedError } from '../../../src/modules/costshare/costshare-errors.js';
import { InvitationResendService } from '../../../src/modules/costshare/invitations/invitation-resend.service.js';
import { ProposalsController } from '../../../src/modules/costshare/proposals.controller.js';
import {
  ACTOR,
  EVENT,
  harness,
  OUTSIDER,
  participant,
  PARTICIPANT_A,
  PARTICIPANT_B,
  snapshot,
  type Harness,
} from './support/costshare-fakes.js';

const NOW = new Date('2026-09-20T12:00:00.000Z');
const HOUR = 3_600_000;

let h: Harness;
let resends: InvitationResendService;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  h = harness();
  const dataSource = {
    transaction: async <T>(run: (manager: unknown) => Promise<T>): Promise<T> => run({}),
  };
  resends = new InvitationResendService(
    dataSource as never,
    h.port,
    h.service,
    h.dispatcher as never,
  );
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

async function sentMeetup(): Promise<void> {
  h.port.seed(
    snapshot({
      type: 'meetup',
      participants: [PARTICIPANT_A, PARTICIPANT_B].map((id) => participant(id)),
    }),
  );
  await h.service.setTerms(ACTOR, EVENT, { eventType: 'meetup', scheme: 'EQUAL' });
  await h.service.send(ACTOR, EVENT, { eventType: 'meetup' });
}

const resend = async (participantId: string, eventType: 'meetup' | 'date' = 'meetup') =>
  resends.resend(ACTOR, EVENT, participantId, { eventType });

describe('re-sending an invitation (q312)', () => {
  it('mints a new link replacing the old hash, and moves nothing else', async () => {
    await sentMeetup();
    const before = h.port.get();
    const oldHash = h.port.tokenHashes.get(PARTICIPANT_A);
    const transitions = h.store.transitions.length;
    h.dispatcher.dispatch.mockClear();

    const result = await resend(PARTICIPANT_A);

    expect(result).toEqual({
      eventId: EVENT,
      participantId: PARTICIPANT_A,
      inviteExpiresAt: new Date(NOW.getTime() + 72 * HOUR).toISOString(),
    });
    const after = h.port.get();
    expect(h.port.tokenHashes.get(PARTICIPANT_A)).toMatch(/^[0-9a-f]{64}$/u);
    expect(h.port.tokenHashes.get(PARTICIPANT_A)).not.toBe(oldHash);
    expect(after.participants.find((row) => row.id === PARTICIPANT_A)).toMatchObject({
      status: 'Invited',
      inviteTokenUsedAt: null,
    });
    expect(after.inviteExpiresAt).toEqual(before.inviteExpiresAt);
    expect(after.state).toBe('Sent');
    expect(h.store.transitions).toHaveLength(transitions);

    // Only this participant, with the plaintext whose hash was stored.
    expect(h.dispatcher.dispatch).toHaveBeenCalledTimes(1);
    const issued = h.dispatcher.dispatch.mock.calls[0]?.[2] as {
      participantId: string;
      hash: string;
      token: string;
    }[];
    expect(issued).toHaveLength(1);
    expect(issued[0]).toMatchObject({
      participantId: PARTICIPANT_A,
      hash: h.port.tokenHashes.get(PARTICIPANT_A),
    });
    expect(issued[0]?.token).toMatch(/^[A-Za-z0-9_-]{43}$/u);
  });

  it('refuses a participant who has answered (409) and one on nobody’s list (404)', async () => {
    await sentMeetup();
    await h.service.respond(PARTICIPANT_A, { action: 'approve' });

    const answered = await refusal(() => resend(PARTICIPANT_A));
    expect(answered.reason).toBe('illegal_transition');
    expect(answered.details).toMatchObject({ status: 'Accepted' });

    expect((await refusal(() => resend(OUTSIDER))).reason).toBe('not_found');
  });

  it('is a 404 for anybody who may not edit the event, and a draft is a 409', async () => {
    h.port.seed(snapshot({ type: 'meetup', participants: [participant(PARTICIPANT_A)] }));
    const draft = await refusal(() => resend(PARTICIPANT_A));
    expect(draft.reason).toBe('illegal_transition');

    const stranger = await refusal(() =>
      resends.resend(
        { userId: OUTSIDER, entitlement: { userId: OUTSIDER } },
        EVENT,
        PARTICIPANT_A,
        { eventType: 'meetup' },
      ),
    );
    expect(stranger.reason).toBe('not_found');
  });

  it('is a 410 once the invitations have expired, and 409 on a terminal event', async () => {
    await sentMeetup();
    vi.setSystemTime(new Date(NOW.getTime() + 73 * HOUR));
    expect((await refusal(() => resend(PARTICIPANT_A))).reason).toBe('invitation_expired');

    vi.setSystemTime(NOW);
    h.port.seed({ ...h.port.get(), state: 'Cancelled' });
    expect((await refusal(() => resend(PARTICIPANT_A))).reason).toBe('illegal_transition');
  });

  it('refuses a kind that is not the event’s as a field error', async () => {
    await sentMeetup();
    const wrong = await refusal(() => resend(PARTICIPANT_A, 'date'));
    expect(wrong.reason).toBe('invalid');
    expect(wrong.details).toMatchObject({ errors: [{ field: 'eventType' }] });
  });
});

describe('ProposalsController.resend', () => {
  it('delegates with the request’s entitlement context and refuses a malformed body', async () => {
    await sentMeetup();
    const controller = new ProposalsController({} as never, {} as never, resends);
    const principal = { id: ACTOR.userId } as never;
    const request = { user: { id: ACTOR.userId }, geo: { country: 'DE' } } as never;

    const result = await controller.resend(
      principal,
      request,
      { eventId: EVENT, participantId: PARTICIPANT_B },
      { eventType: 'meetup' },
    );
    expect(result.participantId).toBe(PARTICIPANT_B);

    await expect(
      controller.resend(principal, request, { eventId: EVENT, participantId: PARTICIPANT_B }, {
        eventType: 'group',
      } as never),
    ).rejects.toMatchObject({ status: 400 });
  });
});
