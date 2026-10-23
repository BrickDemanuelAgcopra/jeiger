/**
 * The arena's hand rig (TASK-154, PRD §12 q1251): every gesture, the clips'
 * first and rest frames, and the two promises the scene relies on — a reveal
 * flashes once, and reduced motion (`t = Infinity`) is a rest frame.
 */

import { describe, expect, it } from 'vitest';

import {
  clipFor,
  clipSeconds,
  FINGERS,
  gestureFor,
  introMotion,
  mixGesture,
  motionAt,
  PUMP_SECONDS,
  REST,
  RESULT_SECONDS,
  resultMotion,
  REVEAL_SECONDS,
  revealMotion,
  revealOpen,
  SCISSORS_SPREAD,
  type Clip,
} from '@/lib/game/hand-rig';

describe('gestureFor', () => {
  it('curls every finger for rock, and for a pick nobody may see yet', () => {
    for (const kind of ['rock', null] as const) {
      const { curls, spread } = gestureFor(kind);
      expect(FINGERS.every((finger) => curls[finger] === 1)).toBe(true);
      expect(spread).toBe(0);
    }
  });

  it('opens every finger for paper', () => {
    const { curls } = gestureFor('paper');
    expect(FINGERS.every((finger) => curls[finger] === 0)).toBe(true);
  });

  it('straightens index and middle into a V for scissors, the rest curled', () => {
    const { curls, spread } = gestureFor('scissors');
    expect(curls).toEqual({ thumb: 1, index: 0, middle: 0, ring: 1, pinky: 1 });
    expect(spread).toBe(SCISSORS_SPREAD);
  });

  it('mixes between two gestures and holds the ends outside 0…1', () => {
    const fist = gestureFor('rock');
    const open = gestureFor('paper');
    expect(mixGesture(fist, open, 0.5).curls.index).toBeCloseTo(0.5);
    expect(mixGesture(fist, open, -1)).toEqual(fist);
    expect(mixGesture(fist, open, 2)).toEqual(open);
  });
});

describe('clipFor', () => {
  const hidden = { shown: false, lit: 'none' as const };

  it('opens the arena with the intro', () => {
    expect(clipFor(null, hidden)).toBe('intro');
  });

  it('reveals when a pick becomes public, even if the result lands with it', () => {
    expect(clipFor(hidden, { shown: true, lit: 'none' })).toBe('reveal');
    expect(clipFor(hidden, { shown: true, lit: 'win' })).toBe('reveal');
  });

  it('plays the result when an already-shown hand is lit', () => {
    expect(clipFor({ shown: true, lit: 'none' }, { shown: true, lit: 'loss' })).toBe('result');
  });

  it('settles on anything else: a seal, the next cycle', () => {
    expect(clipFor(hidden, hidden)).toBe('settle');
    expect(clipFor({ shown: true, lit: 'win' }, hidden)).toBe('settle');
  });
});

describe('the clips', () => {
  it('rises the hands out of the floor, the opponent a beat later', () => {
    expect(introMotion(0, 'me').lift).toBeLessThan(-1);
    expect(introMotion(0.1, 'opponent').lift).toBeLessThan(introMotion(0.1, 'me').lift);
  });

  it('pumps the fist before the punch, without moving it toward the other seat', () => {
    for (const t of [0.1, 0.3, 0.6, 0.8]) {
      const frame = revealMotion(t);
      expect(frame.forward).toBe(0);
      expect(frame.flash).toBe(0);
    }
    expect(revealMotion(PUMP_SECONDS / 4).lift).toBeGreaterThan(0.3);
  });

  it('keeps the gesture closed through the pump and opens it on the punch', () => {
    expect(revealOpen(0)).toBe(0);
    expect(revealOpen(PUMP_SECONDS - 0.01)).toBe(0);
    expect(revealOpen(REVEAL_SECONDS)).toBe(1);
  });

  it('flashes once per reveal, at impact (WCAG 2.3.1)', () => {
    // Sample the whole clip at 120 fps and count rising edges of the flash.
    let flashes = 0;
    let lit = false;
    for (let t = 0; t <= REVEAL_SECONDS + 0.5; t += 1 / 120) {
      const on = revealMotion(t).flash > 0.5;
      if (on && !lit) flashes += 1;
      lit = on;
    }
    expect(flashes).toBe(1);
    // A reveal is longer than a third of a second, so even back-to-back
    // reveals stay under three flashes a second.
    expect(REVEAL_SECONDS).toBeGreaterThan(1 / 3);
  });

  it('raises the winner and sinks the loser', () => {
    const win = resultMotion(RESULT_SECONDS, 'win');
    const loss = resultMotion(RESULT_SECONDS, 'loss');
    expect(win.lift).toBeGreaterThan(0.5);
    expect(win.scale).toBeGreaterThan(1);
    expect(loss.lift).toBeLessThan(0);
    expect(loss.scale).toBeLessThan(1);
  });

  it('settles back to the seat from wherever the hand was', () => {
    const from = { lift: 0.7, forward: 0.4, scale: 1.2, tilt: 0.1, flash: 0 };
    expect(motionAt('settle', 0, 'me', 'none', from)).toEqual(from);
    expect(motionAt('settle', RESULT_SECONDS, 'me', 'none', from)).toEqual(REST);
  });
});

describe('reduced motion', () => {
  it('answers t = Infinity with each clip’s rest frame, with no flash', () => {
    const clips: readonly Clip[] = ['intro', 'reveal', 'result', 'settle'];
    for (const clip of clips) {
      for (const lit of ['win', 'loss', 'none'] as const) {
        const frame = motionAt(clip, Number.POSITIVE_INFINITY, 'me', lit);
        expect(frame.flash).toBe(0);
        expect(Number.isFinite(frame.lift + frame.forward + frame.scale + frame.tilt)).toBe(true);
        expect(frame).toEqual(motionAt(clip, clipSeconds(clip) + 10, 'me', lit));
      }
    }
    expect(motionAt('intro', Number.POSITIVE_INFINITY, 'opponent', 'none')).toEqual(REST);
  });
});
