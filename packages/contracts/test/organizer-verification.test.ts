/**
 * TASK-094b · `VER-2` — the organizer's own view of their verification
 * requests, and the one rule a screen draws from them.
 *
 * - The wire schema is the API's projection (no `submittedBy`, no
 *   `decidedBy`) and stays `.strict()`, so a field added to one side and not
 *   the other fails the API's controller test rather than drifting (P51).
 * - The standing is decided by the **newest** request whatever the order, a
 *   lapsed approval reads as expired at `now` before any sweep, and only a
 *   pending request stops a new one — the API's `already_pending`.
 */

import { describe, expect, it } from 'vitest';

import {
  OrganizerVerificationListSchema,
  OrganizerVerificationSchema,
  OrganizerVerificationSubmitSchema,
  VERIFICATION_STATUSES,
  organizerVerificationStanding,
  type OrganizerVerification,
} from '../src/index.js';

const USER = '00000000-0000-4000-8000-0000000000aa';

function row(overrides: Partial<OrganizerVerification> = {}): OrganizerVerification {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    subjectType: 'user',
    subjectId: USER,
    kind: 'organizer',
    status: 'pending',
    documentMediaIds: ['00000000-0000-4000-8000-0000000000d1'],
    reference: null,
    note: null,
    decidedAt: null,
    expiresAt: null,
    createdAt: '2026-09-01T10:00:00.000Z',
    ...overrides,
  };
}

const NOW = new Date('2026-09-27T12:00:00.000Z');

describe('OrganizerVerificationSchema', () => {
  it('accepts the API projection', () => {
    expect(OrganizerVerificationListSchema.safeParse([row()]).success).toBe(true);
  });

  it('refuses the moderator fields the subject is never sent', () => {
    expect(OrganizerVerificationSchema.safeParse({ ...row(), decidedBy: USER }).success).toBe(
      false,
    );
    expect(OrganizerVerificationSchema.safeParse({ ...row(), submittedBy: USER }).success).toBe(
      false,
    );
  });

  it('is only ever the organizer kind about an account', () => {
    expect(OrganizerVerificationSchema.safeParse({ ...row(), kind: 'license' }).success).toBe(
      false,
    );
    expect(
      OrganizerVerificationSchema.safeParse({ ...row(), subjectType: 'business' }).success,
    ).toBe(false);
  });

  it('submits documents without a kind, one to ten of them', () => {
    const ids = row().documentMediaIds;
    expect(OrganizerVerificationSubmitSchema.safeParse({ documentMediaIds: ids }).success).toBe(
      true,
    );
    expect(
      OrganizerVerificationSubmitSchema.safeParse({ documentMediaIds: ids, kind: 'organizer' })
        .success,
    ).toBe(false);
    expect(OrganizerVerificationSubmitSchema.safeParse({ documentMediaIds: [] }).success).toBe(
      false,
    );
  });
});

describe('organizerVerificationStanding', () => {
  it('is none, and may submit, with no requests', () => {
    expect(organizerVerificationStanding([], NOW)).toEqual({
      state: 'none',
      latest: null,
      canSubmit: true,
    });
  });

  it('reads each status of the newest request, and only pending stops a new one', () => {
    for (const status of VERIFICATION_STATUSES) {
      const standing = organizerVerificationStanding([row({ status })], NOW);
      expect(standing.state).toBe(status);
      expect(standing.canSubmit).toBe(status !== 'pending');
    }
  });

  it('is decided by the newest request whatever the order', () => {
    const older = row({ id: '00000000-0000-4000-8000-000000000002', status: 'rejected' });
    const newer = row({ status: 'approved', createdAt: '2026-09-20T10:00:00.000Z' });
    expect(organizerVerificationStanding([older, newer], NOW).state).toBe('approved');
    expect(organizerVerificationStanding([newer, older], NOW).state).toBe('approved');
  });

  it('reads a lapsed approval as expired before the sweep rewrites it', () => {
    const lapsed = row({ status: 'approved', expiresAt: '2026-09-27T12:00:00.000Z' });
    expect(organizerVerificationStanding([lapsed], NOW).state).toBe('expired');
    const live = row({ status: 'approved', expiresAt: '2026-09-27T12:00:01.000Z' });
    expect(organizerVerificationStanding([live], NOW).state).toBe('approved');
  });

  it('refuses a new request while any request is pending, even an older one', () => {
    const pending = row({ id: '00000000-0000-4000-8000-000000000002' });
    const newer = row({ status: 'rejected', createdAt: '2026-09-20T10:00:00.000Z' });
    const standing = organizerVerificationStanding([newer, pending], NOW);
    expect(standing.state).toBe('rejected');
    expect(standing.canSubmit).toBe(false);
  });
});
