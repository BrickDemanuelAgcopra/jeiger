/**
 * TASK-094b · `GET` and `POST /me/verification/organizer` answer the shape
 * `OrganizerVerificationSchema` parses (P70's projection, P51's rule): the web
 * screen parses with it, so a field added here and not there — or a
 * moderator's id leaking onto the subject's own view — fails this test.
 */

import { describe, expect, it } from 'vitest';
import { OrganizerVerificationListSchema, OrganizerVerificationSchema } from '@jeiger/contracts';

import { MeOrganizerVerificationController } from '../../../src/modules/business/verification/me-organizer-verification.controller.js';
import type { VerificationRow } from '../../../src/modules/business/entities/verification.entity.js';
import type { VerificationService } from '../../../src/modules/business/verification/verification.service.js';
import type { Principal } from '../../../src/modules/identity/identity.types.js';

const USER = '00000000-0000-4000-8000-0000000000aa';
const MODERATOR = '00000000-0000-4000-8000-0000000000bb';

function row(overrides: Partial<VerificationRow> = {}): VerificationRow {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    subjectType: 'user',
    subjectId: USER,
    kind: 'organizer',
    status: 'rejected',
    documentMediaIds: ['00000000-0000-4000-8000-0000000000d1'],
    reference: 'CH-1234',
    submittedBy: USER,
    note: 'The document is unreadable.',
    decidedBy: MODERATOR,
    decidedAt: new Date('2026-09-02T10:00:00.000Z'),
    expiresAt: null,
    createdAt: new Date('2026-09-01T10:00:00.000Z'),
    updatedAt: new Date('2026-09-02T10:00:00.000Z'),
    ...overrides,
  };
}

const principal = { id: USER } as Principal;

describe('MeOrganizerVerificationController', () => {
  it('lists requests in the shape the web parses, without the moderator', async () => {
    const service = { forOrganizer: async () => [row()] } as unknown as VerificationService;
    const answer = await new MeOrganizerVerificationController(service).mine(principal);
    expect(OrganizerVerificationListSchema.parse(answer)).toHaveLength(1);
    expect(JSON.stringify(answer)).not.toContain(MODERATOR);
  });

  it('answers a submission in the same shape', async () => {
    const service = {
      submitOrganizer: async () =>
        row({ status: 'pending', note: null, decidedBy: null, decidedAt: null }),
    } as unknown as VerificationService;
    const answer = await new MeOrganizerVerificationController(service).submit(principal, {
      documentMediaIds: ['00000000-0000-4000-8000-0000000000d1'],
    });
    expect(OrganizerVerificationSchema.parse(answer).status).toBe('pending');
  });
});
