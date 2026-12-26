/**
 * The face-off's motion (PRD §12 q1345, q1502): the keys light in turn from
 * the Commit and stop at the result, never faster than three times a second
 * per key (WCAG 2.3.1); a win explodes for the server's winner and a draw
 * explodes nothing; the loser is gone afterwards and both are back for the
 * next round; disposing leaves nothing running.
 *
 * jsdom draws no canvas, so the hall paints on a context that ignores it.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RpsHandKind } from '@jeiger/contracts';
import { RPS_BOUT } from '@jeiger/ui';

import { BURST_AT_MS, FaceOffMotion, ROUND_MS, type Shot } from '@/components/play/face-off-motion';
import { Hall, type HallLook } from '@/components/play/hall';

const shades = { deep: '#111111', low: '#222222', mid: '#333333', high: '#444444' };
const LOOK: HallLook = {
  me: shades,
  opponent: { ...shades, mid: '#555555' },
  ink: '#000000',
  dusk: '#101010',
  light: '#ffffff',
  plinth: '#202020',
  house: {
    low: '#202020',
    step: '#262626',
    edge: '#404040',
    rail: '#808080',
    aisle: '#303030',
    wear: [['#303030', '#404040']],
    skin: ['#a08070'],
    hair: ['#000000'],
  },
  ring: null,
  ringColour: '#ffffff',
};

/** A 2D context that takes every call: what is asserted is what the hall was asked to do. */
function context(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const values: Record<PropertyKey, unknown> = { canvas };
  return new Proxy(values, {
    get: (held, name) =>
      name in held ? held[name] : () => ({ addColorStop: () => undefined, width: 0 }),
    set: (held, name, value) => {
      held[name] = value;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
}

const WORDS = {
  rock: 'Rock',
  paper: 'Paper',
  scissors: 'Scissors',
  shoot: 'Shoot!',
  fight: 'Fight!',
  win: 'You win',
  loss: 'They win',
  draw: 'Same!',
};

const WAITING: Shot = {
  me: { kind: 'rock', act: 'idle', mood: 'idle' },
  opponent: { kind: 'rock', act: 'idle', mood: 'idle' },
};
const LOST: Shot = {
  me: { kind: 'paper', act: 'lose', mood: 'dizzy' },
  opponent: { kind: 'scissors', act: 'win', mood: 'happy' },
};
const DRAWN: Shot = {
  me: { kind: 'rock', act: 'draw', mood: 'idle' },
  opponent: { kind: 'rock', act: 'draw', mood: 'idle' },
};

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
  const canvas = () => document.createElement('canvas');
  const hall = Hall.on(canvas(), canvas(), LOOK, false);
  if (hall === null) throw new Error('the stand-in context was not used');
  const explode = vi.spyOn(hall, 'explode');
  const svg = () => document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const seats = { me: document.createElement('div'), opponent: document.createElement('div') };
  const call = document.createElement('span');
  // jsdom lays nothing out, and a hall with no size stands nobody anywhere.
  const stage = document.createElement('div');
  Object.defineProperties(stage, { clientWidth: { value: 390 }, clientHeight: { value: 420 } });
  const motion = new FaceOffMotion({
    keysRoot: arena,
    stage,
    seats,
    characters: { me: svg(), opponent: svg() },
    ring,
    call,
    hall,
    words: WORDS,
  });
  motion.resize();
  motion.follow(WAITING, null);
  return { motion, hall, keys, explode, seats, call, stage };
}

beforeEach(() => {
  vi.useFakeTimers();
  // jsdom has no scrolling, and lays every arena out at the very top.
  vi.spyOn(globalThis, 'scrollBy').mockImplementation(() => undefined);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
    this: HTMLCanvasElement,
  ) {
    return context(this) as never;
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('FaceOffMotion', () => {
  it('lights the keys in turn once armed, and stops when the winner is out', () => {
    const { motion, keys } = build();
    expect(keys.rock).not.toHaveBeenCalled();

    motion.setArmed(true);
    vi.advanceTimersByTime(1_000);
    for (const kind of ['rock', 'paper', 'scissors'] as const) {
      expect(keys[kind]).toHaveBeenCalled();
    }

    motion.play(LOST);
    vi.advanceTimersByTime(BURST_AT_MS + 100);
    const after = keys.rock.mock.calls.length + keys.paper.mock.calls.length;
    vi.advanceTimersByTime(1_000);
    expect(keys.rock.mock.calls.length + keys.paper.mock.calls.length).toBe(after);
    motion.dispose();
  });

  it('never lights one key more than three times a second', () => {
    const { motion, keys } = build();
    motion.setArmed(true);
    motion.play(LOST);
    vi.advanceTimersByTime(3_000);
    for (const kind of ['rock', 'paper', 'scissors'] as const) {
      expect(keys[kind].mock.calls.length).toBeLessThanOrEqual(3 * 3);
    }
    motion.dispose();
  });

  it('calls the beats, explodes for the server’s winner and leaves only them standing', () => {
    const { motion, explode, seats, call } = build();
    motion.play(LOST);
    vi.advanceTimersByTime(50);
    expect(call).toHaveTextContent('Rock');
    vi.advanceTimersByTime(BURST_AT_MS - 200);
    expect(explode).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1_600);
    expect(explode).toHaveBeenCalledExactlyOnceWith('opponent');
    expect(call).toHaveTextContent('They win');
    expect(seats.me.style.visibility).toBe('hidden');
    expect(seats.opponent.style.visibility).toBe('');

    vi.advanceTimersByTime(ROUND_MS - BURST_AT_MS);
    motion.settle();
    vi.advanceTimersByTime(2_000);
    expect(seats.me.style.visibility).toBe('');
    motion.dispose();
  });

  it('stages the same bout whoever the server says won', () => {
    const WON: Shot = { me: LOST.opponent, opponent: LOST.me };
    const [lost, won, drawn] = [LOST, WON, DRAWN].map((shot) => {
      const { motion, hall, call } = build();
      const land = vi.spyOn(hall, 'land');
      const cheer = vi.spyOn(hall, 'cheer');
      motion.play(shot);
      vi.advanceTimersByTime(BURST_AT_MS - 5_000);
      // The bout is on and nobody has been named.
      expect(call).not.toHaveTextContent(/win|same/iu);
      // Past the last blow, short of the explosion.
      vi.advanceTimersByTime(4_500);
      motion.dispose();
      return { landed: land.mock.calls, cheered: cheer.mock.calls };
    });
    expect(lost?.landed).toHaveLength(RPS_BOUT.filter((blow) => blow.ducked !== true).length);
    expect(won).toEqual(lost);
    expect(drawn).toEqual(lost);
  });

  it('scrolls back to an arena the Commit left off screen, and leaves one in view alone', () => {
    const scrollBy = vi.spyOn(globalThis, 'scrollBy').mockImplementation(() => undefined);
    const { motion, stage } = build();
    const top = vi.spyOn(stage, 'getBoundingClientRect');
    top.mockReturnValue({ top: 120 } as DOMRect);
    motion.play(LOST);
    expect(scrollBy).not.toHaveBeenCalled();
    top.mockReturnValue({ top: -300 } as DOMRect);
    motion.play(LOST);
    expect(scrollBy).toHaveBeenCalledExactlyOnceWith({ top: -308, behavior: 'smooth' });
    motion.dispose();
  });

  it('explodes nothing on a draw', () => {
    const { motion, explode, seats, call } = build();
    motion.play(DRAWN);
    vi.advanceTimersByTime(BURST_AT_MS);
    expect(call).toHaveTextContent('Same!');
    expect(explode).not.toHaveBeenCalled();
    expect(seats.me.style.visibility).toBe('');
    expect(seats.opponent.style.visibility).toBe('');
    motion.dispose();
  });

  it('is not broken by a stage measured before it is laid out', () => {
    const { motion, hall, seats } = build();
    hall.resize(0, 0);
    vi.advanceTimersByTime(500);
    expect(seats.me.style.transform).not.toContain('NaN');
    expect(seats.me.style.visibility).toBe('');
    motion.dispose();
  });

  it('leaves nothing running once disposed', () => {
    const { motion } = build();
    motion.setArmed(true);
    motion.play(LOST);
    vi.advanceTimersByTime(500);
    motion.dispose();
    vi.advanceTimersByTime(50);
    expect(vi.getTimerCount()).toBe(0);
  });
});
