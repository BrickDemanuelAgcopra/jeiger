/**
 * The face-off's motion (PRD §12 q1345): the keys light in turn from the
 * Commit and stop at the result, never faster than three times a second per
 * key (WCAG 2.3.1); a win rains the winner's sign and a draw rains nothing;
 * disposing leaves nothing behind.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RpsHandKind } from '@jeiger/contracts';

import { FaceOffMotion } from '@/components/play/face-off-motion';

function coin(kind: RpsHandKind): HTMLElement {
  const el = document.createElement('span');
  el.dataset['slot'] = 'rps-signal-coin';
  el.dataset['kind'] = kind;
  el.hidden = true;
  return el;
}

function build() {
  const arena = document.createElement('div');
  const keys = Object.fromEntries(
    (['rock', 'paper', 'scissors'] as const).map((kind) => {
      const key = document.createElement('label');
      key.setAttribute('data-testid', `rps-tile-${kind}`);
      const animate = vi.fn();
      Object.defineProperty(key, 'animate', { value: animate });
      arena.appendChild(key);
      return [kind, animate];
    }),
  ) as Record<RpsHandKind, ReturnType<typeof vi.fn>>;
  const ring = document.createElement('div');
  for (let i = 0; i < 6; i += 1) {
    const el = document.createElement('span');
    el.setAttribute('data-ring-coin', '');
    ring.appendChild(el);
  }
  const rain = document.createElement('div');
  const motion = new FaceOffMotion({
    keysRoot: arena,
    me: document.createElement('div'),
    opponent: document.createElement('div'),
    ring,
    rain,
    drops: { rock: coin('rock'), paper: coin('paper'), scissors: coin('scissors') },
  });
  return { motion, keys, rain };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('FaceOffMotion', () => {
  it('lights the keys in turn once armed, and stops when the signs land', () => {
    const { motion, keys } = build();
    expect(keys.rock).not.toHaveBeenCalled();

    motion.setArmed(true);
    vi.advanceTimersByTime(1_000);
    for (const kind of ['rock', 'paper', 'scissors'] as const) {
      expect(keys[kind]).toHaveBeenCalled();
    }

    motion.land('me', 'paper');
    const after = keys.rock.mock.calls.length + keys.paper.mock.calls.length;
    vi.advanceTimersByTime(1_000);
    expect(keys.rock.mock.calls.length + keys.paper.mock.calls.length).toBe(after);
    motion.dispose();
  });

  it('never lights one key more than three times a second', () => {
    const { motion, keys } = build();
    motion.setArmed(true);
    motion.swing();
    vi.advanceTimersByTime(3_000);
    for (const kind of ['rock', 'paper', 'scissors'] as const) {
      expect(keys[kind].mock.calls.length).toBeLessThanOrEqual(3 * 3);
    }
    motion.dispose();
  });

  it('rains the winner’s sign, and nothing on a draw', () => {
    const won = build();
    won.motion.land('opponent', 'scissors');
    vi.advanceTimersByTime(60);
    const drops = [...won.rain.querySelectorAll<HTMLElement>('[data-slot="rps-signal-coin"]')];
    expect(drops.length).toBeGreaterThan(0);
    expect(drops.every((el) => el.dataset['kind'] === 'scissors' && !el.hidden)).toBe(true);
    won.motion.dispose();
    expect(won.rain.children).toHaveLength(0);

    const drawn = build();
    drawn.motion.land(null, null);
    vi.advanceTimersByTime(2_000);
    expect(drawn.rain.children).toHaveLength(0);
    drawn.motion.dispose();
  });
});
