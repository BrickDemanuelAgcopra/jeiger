import { describe, expect, it } from 'vitest';

import {
  COST_SHARE_ERROR_CODES,
  INVITATION_TOKEN_LENGTH,
  InvitationAnswerSchema,
  InvitationLinkAnswerSchema,
  InvitationTokenSchema,
  PROPOSAL_ROUND_STATUSES,
} from '../src/index.js';

const PARTICIPANT = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
const VENUE = '9b2504e0-4f89-41d3-9a0c-0305e82c3309';
const TOKEN = 'A'.repeat(INVITATION_TOKEN_LENGTH);

describe('InvitationTokenSchema', () => {
  it('accepts exactly 43 base64url characters — 32 bytes without padding', () => {
    expect(InvitationTokenSchema.safeParse(TOKEN).success).toBe(true);
    expect(InvitationTokenSchema.safeParse(`${'a-_9'.repeat(10)}xyz`).success).toBe(true);
  });

  it('refuses padding, other alphabets and other lengths', () => {
    for (const bad of [`${TOKEN}=`, 'A'.repeat(42), 'A'.repeat(44), `${'A'.repeat(42)}+`, '']) {
      expect(InvitationTokenSchema.safeParse(bad).success).toBe(false);
    }
  });
});

describe('InvitationAnswerSchema (in-app)', () => {
  it('takes approve and reject with nothing else', () => {
    expect(InvitationAnswerSchema.safeParse({ action: 'approve' }).success).toBe(true);
    expect(InvitationAnswerSchema.safeParse({ action: 'reject' }).success).toBe(true);
    expect(InvitationAnswerSchema.safeParse({ action: 'approve', pct: 50 }).success).toBe(false);
  });

  it('takes a counter with pct, startsAt and venueId', () => {
    const parsed = InvitationAnswerSchema.safeParse({
      action: 'counter',
      pct: 40,
      startsAt: '2026-10-01T19:00:00+02:00',
      venueId: VENUE,
    });
    expect(parsed.success).toBe(true);
  });

  it('refuses a token on the in-app route — the session says who', () => {
    expect(InvitationAnswerSchema.safeParse({ action: 'approve', token: TOKEN }).success).toBe(
      false,
    );
  });

  it('refuses unknown actions and out-of-range percentages', () => {
    expect(InvitationAnswerSchema.safeParse({ action: 'maybe' }).success).toBe(false);
    expect(InvitationAnswerSchema.safeParse({ action: 'counter', pct: 101 }).success).toBe(false);
    expect(InvitationAnswerSchema.safeParse({ action: 'counter', pct: 12.5 }).success).toBe(false);
  });
});

describe('InvitationLinkAnswerSchema (public)', () => {
  it('is bound to a token and a participant id', () => {
    expect(
      InvitationLinkAnswerSchema.safeParse({
        action: 'reject',
        participantId: PARTICIPANT,
        token: TOKEN,
      }).success,
    ).toBe(true);
    expect(
      InvitationLinkAnswerSchema.safeParse({ action: 'reject', participantId: PARTICIPANT })
        .success,
    ).toBe(false);
    expect(InvitationLinkAnswerSchema.safeParse({ action: 'reject', token: TOKEN }).success).toBe(
      false,
    );
  });

  it('carries a counter-proposal alongside the binding', () => {
    expect(
      InvitationLinkAnswerSchema.safeParse({
        action: 'counter',
        participantId: PARTICIPANT,
        token: TOKEN,
        venueId: VENUE,
      }).success,
    ).toBe(true);
  });
});

describe('catalogues', () => {
  it('gives a counter-proposal its field error codes', () => {
    expect(COST_SHARE_ERROR_CODES).toEqual(
      expect.arrayContaining(['empty_proposal', 'not_in_future', 'venue_unavailable']),
    );
  });

  it('has a pending round and the three ends P47 decides', () => {
    expect(PROPOSAL_ROUND_STATUSES).toEqual(['pending', 'approved', 'rejected', 'expired']);
  });
});
