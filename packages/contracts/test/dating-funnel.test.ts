/**
 * The dating funnel's vocabulary (P75 · `ANA-1`, feature map §34).
 *
 * Swept rather than sampled: every swipe kind with every signal, every match
 * change and every verification outcome maps into the closed list, and every
 * step in the list is reachable from something a service announces — a step
 * nothing can produce is a dashboard row that always reads zero.
 */

import { describe, expect, it } from 'vitest';

import {
  DATING_FUNNEL_STEPS,
  datingFunnelStepOfMatchChange,
  datingFunnelStepOfVerification,
  datingFunnelStepsOfSwipe,
  PERSON_VERIFICATION_KINDS,
  SWIPE_LOG_KINDS,
  type DatingFunnelStep,
  type DatingMatchChange,
} from '../src/index.js';

const SIGNALS = [undefined, 'superswipe', 'note'] as const;
const CHANGES: readonly DatingMatchChange[] = [
  'first_move',
  'extended',
  'expired',
  'rematched',
  'unmatched',
  'paused',
  'resumed',
];
const OUTCOMES = ['started', 'approved', 'rejected'] as const;

function everyProducedStep(): Set<DatingFunnelStep> {
  // `matched` is `DatingEvents.matchCreated`'s, which takes no input to map.
  const produced = new Set<DatingFunnelStep>(['matched']);
  for (const action of SWIPE_LOG_KINDS) {
    for (const signal of SIGNALS) {
      for (const step of datingFunnelStepsOfSwipe({ action, signal })) produced.add(step);
    }
  }
  for (const change of CHANGES) {
    const step = datingFunnelStepOfMatchChange(change);
    if (step !== null) produced.add(step);
  }
  for (const kind of PERSON_VERIFICATION_KINDS) {
    for (const outcome of OUTCOMES) produced.add(datingFunnelStepOfVerification(kind, outcome));
  }
  return produced;
}

describe('the dating funnel steps', () => {
  it('maps every input into the closed list', () => {
    for (const step of everyProducedStep()) expect(DATING_FUNNEL_STEPS).toContain(step);
  });

  it('can produce every step it lists', () => {
    expect([...everyProducedStep()].toSorted()).toEqual([...DATING_FUNNEL_STEPS].toSorted());
  });

  it('counts a SuperSwipe and a Note as a like as well, whichever way it is announced', () => {
    expect(datingFunnelStepsOfSwipe({ action: 'like', signal: 'superswipe' })).toEqual([
      'liked',
      'superswiped',
    ]);
    expect(datingFunnelStepsOfSwipe({ action: 'superswipe' })).toEqual(['liked', 'superswiped']);
    expect(datingFunnelStepsOfSwipe({ action: 'like', signal: 'note' })).toEqual([
      'liked',
      'note_sent',
    ]);
    expect(datingFunnelStepsOfSwipe({ action: 'like' })).toEqual(['liked']);
  });

  it('counts at most one like per swipe, so likes → matches has an honest denominator', () => {
    for (const action of SWIPE_LOG_KINDS) {
      for (const signal of SIGNALS) {
        const likes = datingFunnelStepsOfSwipe({ action, signal }).filter((s) => s === 'liked');
        expect(likes.length).toBeLessThanOrEqual(1);
      }
    }
  });

  it('counts nothing for a window a mode paused or resumed', () => {
    expect(datingFunnelStepOfMatchChange('paused')).toBeNull();
    expect(datingFunnelStepOfMatchChange('resumed')).toBeNull();
  });
});
