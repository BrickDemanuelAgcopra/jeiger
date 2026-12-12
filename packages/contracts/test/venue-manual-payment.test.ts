import { describe, expect, it } from 'vitest';

import {
  VenuePaymentProfileWriteSchema,
  VenuePaymentProofWriteSchema,
  venueManualConfirmBy,
  venueProofReferenceKey,
} from '../src/index.js';

describe('the manual QR rail (TASK-282, EVT-26)', () => {
  it('compares references without case or spacing, so a receipt cannot be sent twice', () => {
    expect(venueProofReferenceKey('9012 345 678')).toBe('9012345678');
    expect(venueProofReferenceKey('abc-12 3')).toBe('ABC123');
    expect(venueProofReferenceKey('ABC123')).toBe(venueProofReferenceKey('abc 123'));
  });

  it('gives the venue its hours to answer, never past the slot’s start', () => {
    const now = new Date('2026-12-14T00:00:00Z');
    expect(venueManualConfirmBy(now, 12, new Date('2026-12-20T00:00:00Z')).toISOString()).toBe(
      '2026-12-14T12:00:00.000Z',
    );
    expect(venueManualConfirmBy(now, 12, new Date('2026-12-14T03:00:00Z')).toISOString()).toBe(
      '2026-12-14T03:00:00.000Z',
    );
    // A start already past still answers now, never an instant before it.
    expect(venueManualConfirmBy(now, 12, new Date('2026-12-13T00:00:00Z'))).toEqual(now);
  });

  it('refuses to take payment by QR without a QR', () => {
    const base = { qrMediaId: null, accountName: 'Dink Yard', wallet: 'gcash', instructions: null };
    expect(VenuePaymentProfileWriteSchema.safeParse({ ...base, active: false }).success).toBe(true);
    const refused = VenuePaymentProfileWriteSchema.safeParse({ ...base, active: true });
    expect(refused.success).toBe(false);
    expect(refused.error?.issues[0]?.path).toEqual(['qrMediaId']);
  });

  it('reads a proof’s reference as typed and refuses one with symbols', () => {
    const proof = {
      amountMinor: 150_000,
      receiptMediaId: '00000000-0000-4000-8000-000000000001',
    };
    expect(
      VenuePaymentProofWriteSchema.safeParse({ ...proof, reference: '9012 345 678' }).success,
    ).toBe(true);
    expect(
      VenuePaymentProofWriteSchema.safeParse({ ...proof, reference: '<script>' }).success,
    ).toBe(false);
    expect(VenuePaymentProofWriteSchema.safeParse({ ...proof, reference: '12' }).success).toBe(
      false,
    );
  });
});
