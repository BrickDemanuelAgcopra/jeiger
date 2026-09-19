/**
 * Trust & Safety ▸ Verification's preset table (P74 · `VER-1`): every status
 * reachable, the under-age tab asking the API for escalations in every status,
 * and query-string values that cannot be abused into a different request.
 */

import { PERSON_VERIFICATION_STATUSES } from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import {
  offsetOf,
  STATUSES_WITH_A_TAB,
  VERIFICATION_QUEUE_IDS,
  VERIFICATION_QUEUES,
  verificationKindOf,
  verificationQueueOf,
} from '@/lib/verification-queues';

describe('VERIFICATION_QUEUES', () => {
  it('gives every status a tab, so no attempt is unreachable from the console', () => {
    expect(STATUSES_WITH_A_TAB.toSorted()).toEqual([...PERSON_VERIFICATION_STATUSES].toSorted());
  });

  it('opens on the review queue — the one a reviewer works', () => {
    expect(VERIFICATION_QUEUE_IDS[0]).toBe('review');
    expect(verificationQueueOf(undefined)).toBe('review');
  });

  it('asks for escalations without a status, so the API lists them in every status', () => {
    expect(VERIFICATION_QUEUES.underage.query).toEqual({ underage: true });
  });

  it('reads an unknown tab, kind or offset as the default rather than passing it on', () => {
    expect(verificationQueueOf('everything')).toBe('review');
    expect(verificationQueueOf('underage')).toBe('underage');
    expect(verificationKindOf('passport')).toBeUndefined();
    expect(verificationKindOf('id')).toBe('id');
    expect(offsetOf('-25')).toBe(0);
    expect(offsetOf('2.5')).toBe(0);
    expect(offsetOf('abc')).toBe(0);
    expect(offsetOf('50')).toBe(50);
  });
});
