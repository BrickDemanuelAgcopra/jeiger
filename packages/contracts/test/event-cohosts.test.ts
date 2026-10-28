/**
 * The co-host wire shapes (TASK-171 · `EVT-14`): strict, so a field the API
 * adds without the contract is caught at the client's parse, and the list
 * carries only live rows.
 */

import { describe, expect, it } from 'vitest';

import {
  CohostInviteSchema,
  EVENT_COHOST_STATUSES,
  EventCohostListSchema,
  EventCohostSchema,
  LIVE_COHOST_STATUSES,
} from '../src/event-cohosts.js';

const ANA = '1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d';

const row = {
  userId: ANA,
  displayName: 'Ana López',
  status: 'accepted',
  invitedAt: '2026-10-24T10:00:00.000Z',
  answeredAt: '2026-10-24T10:05:00.000Z',
  self: false,
};

describe('event co-hosts', () => {
  it('names four statuses, two of them live', () => {
    expect(EVENT_COHOST_STATUSES).toEqual(['pending', 'accepted', 'declined', 'removed']);
    expect(LIVE_COHOST_STATUSES).toEqual(['pending', 'accepted']);
  });

  it('lists only pending and accepted rows', () => {
    expect(EventCohostSchema.safeParse(row).success).toBe(true);
    expect(EventCohostSchema.safeParse({ ...row, status: 'declined' }).success).toBe(false);
    expect(EventCohostSchema.safeParse({ ...row, status: 'removed' }).success).toBe(false);
  });

  it('is strict about every shape', () => {
    expect(EventCohostSchema.safeParse({ ...row, email: 'ana@example.com' }).success).toBe(false);
    expect(
      EventCohostListSchema.safeParse({ open: true, manage: true, max: 10, items: [row], extra: 1 })
        .success,
    ).toBe(false);
    expect(CohostInviteSchema.safeParse({ userId: ANA, role: 'creator' }).success).toBe(false);
  });

  it('asks for an account id to invite, nothing else', () => {
    expect(CohostInviteSchema.safeParse({ userId: ANA }).success).toBe(true);
    expect(CohostInviteSchema.safeParse({ userId: 'ana@example.com' }).success).toBe(false);
  });
});
