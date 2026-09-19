/**
 * P77: the `?done=` outcome on a settlement page is a closed list, and every
 * decision the console offers has a sentence.
 */

import { describe, expect, it } from 'vitest';

import {
  SETTLEMENT_DECISION_DONE,
  SETTLEMENT_DECISIONS,
  settlementDecisionDone,
} from '@/lib/settlement-decisions';

describe('settlementDecisionDone', () => {
  it('names each decision, and nothing else', () => {
    for (const decision of SETTLEMENT_DECISIONS) {
      expect(settlementDecisionDone(decision)).toBe(decision);
      expect(SETTLEMENT_DECISION_DONE[decision].length).toBeGreaterThan(0);
    }
    for (const value of [undefined, '', 'Release', 'delete', ['release'], 'release ']) {
      expect(settlementDecisionDone(value)).toBeNull();
    }
  });
});
