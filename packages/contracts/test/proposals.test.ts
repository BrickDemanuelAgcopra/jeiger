import { describe, expect, it } from 'vitest';

import {
  COST_SHARE_ERROR_CODES,
  EVENT_FUNNEL_STEPS,
  EventResponsesViewSchema,
  InvitationResendResultSchema,
  InvitationResendSchema,
  PARTICIPANT_TRIGGER_RULES,
  ProposalDecisionResultSchema,
  ProposalDecisionSchema,
} from '../src/index.js';

const ID = '0b6c8a52-6b0e-4c7e-9d1a-2f4f8e1a7c11';
const AT = '2026-10-01T12:00:00.000Z';

describe('P47 participant triggers (CS-6)', () => {
  it('re-invites only an acceptance, and lapses only a counter-proposal', () => {
    expect(PARTICIPANT_TRIGGER_RULES.terms_changed).toEqual({
      from: ['Accepted'],
      to: ['Invited'],
    });
    expect(PARTICIPANT_TRIGGER_RULES.round_expired).toEqual({
      from: ['CounterProposed'],
      to: ['Rejected'],
    });
  });

  it('catalogues the unbalanced-share refusal', () => {
    expect(COST_SHARE_ERROR_CODES).toContain('share_unbalanced');
  });
});

describe('ProposalDecisionSchema', () => {
  it('takes the kind and nothing else', () => {
    expect(ProposalDecisionSchema.safeParse({ eventType: 'date' }).success).toBe(true);
    expect(ProposalDecisionSchema.safeParse({ eventType: 'standard' }).success).toBe(false);
    expect(ProposalDecisionSchema.safeParse({ eventType: 'date', pct: 40 }).success).toBe(false);
  });

  it('describes a result', () => {
    expect(
      ProposalDecisionResultSchema.safeParse({
        eventId: ID,
        roundId: ID,
        roundStatus: 'approved',
        participantId: ID,
        participantStatus: 'Accepted',
        state: 'Confirmed',
        reinvitedParticipantIds: [],
        inviteExpiresAt: AT,
      }).success,
    ).toBe(true);
  });
});

describe('InvitationResendSchema (P53, q312)', () => {
  it('takes the kind and nothing else, and answers the unchanged window', () => {
    expect(InvitationResendSchema.safeParse({ eventType: 'date' }).success).toBe(true);
    expect(InvitationResendSchema.safeParse({ eventType: 'date', token: 'x' }).success).toBe(false);
    expect(
      InvitationResendResultSchema.parse({ eventId: ID, participantId: ID, inviteExpiresAt: AT }),
    ).toEqual({ eventId: ID, participantId: ID, inviteExpiresAt: AT });
    expect(InvitationResendResultSchema.safeParse({ eventId: ID, participantId: ID }).success).toBe(
      false,
    );
  });
});

describe('EventResponsesViewSchema', () => {
  it('parses a console row with a pending round', () => {
    const parsed = EventResponsesViewSchema.safeParse({
      eventId: ID,
      eventType: 'meetup',
      state: 'Sent',
      scheme: 'EQUAL',
      inviteExpiresAt: AT,
      maxRounds: 3,
      counts: { Invited: 0, Accepted: 0, Rejected: 0, CounterProposed: 1 },
      participants: [
        {
          participantId: ID,
          name: 'Sam',
          status: 'CounterProposed',
          sharePct: 50,
          respondedAt: AT,
          linkOpen: false,
          roundsUsed: 1,
          pendingRoundId: ID,
          rounds: [
            {
              id: ID,
              roundNo: 1,
              status: 'pending',
              proposedPct: 30,
              proposedStartsAt: null,
              proposedVenue: null,
              createdAt: AT,
              expiresAt: AT,
              decidedAt: null,
            },
          ],
        },
      ],
    });
    expect(parsed.success).toBe(true);
  });
});

describe('EVENT_FUNNEL_STEPS (PDD §17)', () => {
  it('holds PRD §9 funnel in order, then rounds and expiry', () => {
    expect(EVENT_FUNNEL_STEPS.slice(0, 4)).toEqual(['created', 'sent', 'accepted', 'confirmed']);
    expect(EVENT_FUNNEL_STEPS).toEqual(
      expect.arrayContaining(['counter_proposed', 'round_expired', 'expired']),
    );
    expect(new Set(EVENT_FUNNEL_STEPS).size).toBe(EVENT_FUNNEL_STEPS.length);
  });
});
