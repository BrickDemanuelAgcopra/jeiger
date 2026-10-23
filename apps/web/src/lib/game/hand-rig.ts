/**
 * The arena's hands as numbers (TASK-154, PRD §12 q1251).
 *
 * `use-three-scene.ts` builds each hand from a palm and five jointed fingers
 * and, every frame, asks this module where they go. Nothing here touches
 * WebGL, so every gesture and every frame of every clip is a unit test — the
 * same split P62 made for `poseFor`, one level down.
 *
 * ## What it decides, and what it never does
 *
 * It shapes and moves a hand **the pose already decided**. Which gesture a
 * hand shows, whether it is sealed, who won: all of that is `ScenePose`, and
 * the pose is the server's (`poseFor`, RPS-6). A clip only says how to get
 * there — the "rock, paper, scissors" pump, the punch toward the other seat,
 * the winner rising — so no animation can show a pick the room has not made
 * public.
 *
 * ## Reduced motion
 *
 * Every clip has a rest frame (`t` past its length). The scene asks for that
 * frame directly under `prefers-reduced-motion`, so a pose snaps and nothing
 * flashes (WCAG 2.3.3).
 */
import type { RpsHandKind } from '@jeiger/contracts';

export const FINGERS = ['thumb', 'index', 'middle', 'ring', 'pinky'] as const;
export type Finger = (typeof FINGERS)[number];

/** 0 is straight, 1 is curled into the palm. */
export type Curls = Readonly<Record<Finger, number>>;

export interface Gesture {
  readonly curls: Curls;
  /** Radians each of index and middle leans away from the other: scissors' V. */
  readonly spread: number;
}

const FIST: Curls = { thumb: 1, index: 1, middle: 1, ring: 1, pinky: 1 };
const OPEN: Curls = { thumb: 0, index: 0, middle: 0, ring: 0, pinky: 0 };
const V: Curls = { thumb: 1, index: 0, middle: 0, ring: 1, pinky: 1 };

/** The scissors' V, either side of upright. */
export const SCISSORS_SPREAD = 0.32;

/**
 * The hand for a signal. `null` — nothing known yet, or a sealed pick the
 * viewer may not see — is a closed fist, the same as rock: a hidden pick and a
 * rock look alike until the reveal, which is the game.
 */
export function gestureFor(kind: RpsHandKind | null): Gesture {
  switch (kind) {
    case 'paper':
      return { curls: OPEN, spread: 0 };
    case 'scissors':
      return { curls: V, spread: SCISSORS_SPREAD };
    case 'rock':
    case null:
      return { curls: FIST, spread: 0 };
  }
}

function lerp(from: number, to: number, t: number): number {
  return from + (to - from) * t;
}

export function clamp01(t: number): number {
  return t <= 0 ? 0 : t >= 1 ? 1 : t;
}

/** Between two gestures; `t` outside 0…1 is held at the nearer end. */
export function mixGesture(from: Gesture, to: Gesture, t: number): Gesture {
  const k = clamp01(t);
  const curls = {} as Record<Finger, number>;
  for (const finger of FINGERS) curls[finger] = lerp(from.curls[finger], to.curls[finger], k);
  return { curls, spread: lerp(from.spread, to.spread, k) };
}

export function easeOutCubic(t: number): number {
  const k = clamp01(t);
  return 1 - (1 - k) ** 3;
}

/** Overshoots past 1 and settles: the "snap" of a hand landing on its sign. */
export function easeOutBack(t: number): number {
  const k = clamp01(t);
  const c = 1.70158;
  return 1 + (c + 1) * (k - 1) ** 3 + c * (k - 1) ** 2;
}

/**
 * Where a hand is, relative to its seat.
 *
 * `forward` is toward the other seat, `lift` is up, `scale` multiplies the
 * hand, `tilt` pitches the wrist (radians, positive = knuckles forward), and
 * `flash` is the impact glow, 0…1.
 */
export interface HandMotion {
  readonly lift: number;
  readonly forward: number;
  readonly scale: number;
  readonly tilt: number;
  readonly flash: number;
}

export const REST: HandMotion = { lift: 0, forward: 0, scale: 1, tilt: 0, flash: 0 };

/** Seconds. */
export const INTRO_SECONDS = 0.9;
export const PUMP_SECONDS = 0.9;
export const PUNCH_SECONDS = 0.5;
export const REVEAL_SECONDS = PUMP_SECONDS + PUNCH_SECONDS;
export const RESULT_SECONDS = 0.7;

/**
 * The arena opening: each hand rises out of the floor and lands with a small
 * overshoot. The opponent's starts a beat later, so the two read as arriving
 * rather than appearing.
 */
export function introMotion(t: number, seat: 'me' | 'opponent'): HandMotion {
  const delay = seat === 'me' ? 0 : 0.15;
  const k = easeOutBack((t - delay) / (INTRO_SECONDS - 0.15));
  return { ...REST, lift: lerp(-1.4, 0, k), scale: lerp(0.4, 1, clamp01(k)) };
}

/**
 * "Rock, paper, scissors — shoot". Two pumps of the fist, then the punch:
 * the hand drives toward the other seat, the gesture opens on the way (the
 * scene mixes `gestureFor` by {@link revealOpen}), and it lands with one
 * flash at the moment of impact.
 *
 * One flash per reveal, and a reveal takes {@link REVEAL_SECONDS}: far under
 * WCAG 2.3.1's three flashes a second however fast cycles resolve.
 */
export function revealMotion(t: number): HandMotion {
  if (t < PUMP_SECONDS) {
    const pump = Math.sin((t / PUMP_SECONDS) * Math.PI * 2);
    // Two pumps: up-and-down twice, wrist cocked back on each lift.
    return { ...REST, lift: Math.abs(pump) * 0.45, tilt: -Math.abs(pump) * 0.35 };
  }
  const p = (t - PUMP_SECONDS) / PUNCH_SECONDS;
  if (p >= 1) return { ...REST, forward: 0.55 };
  const drive = easeOutBack(Math.min(1, p / 0.45));
  const impact = p < 0.45 ? 0 : 1 - (p - 0.45) / 0.55;
  return {
    lift: 0,
    forward: drive * 0.55,
    scale: 1 + 0.12 * impact,
    tilt: 0.25 * (1 - drive),
    flash: clamp01(impact),
  };
}

/** How open the revealed gesture is during {@link revealMotion}, 0…1. */
export function revealOpen(t: number): number {
  return easeOutCubic((t - PUMP_SECONDS) / (PUNCH_SECONDS * 0.45));
}

/**
 * After the cycle resolves: the winner rises and grows from where its punch
 * landed, the loser sinks back to its seat. `lit: 'none'` (a draw) stays where
 * the punch put it.
 */
export function resultMotion(t: number, lit: 'win' | 'loss' | 'none'): HandMotion {
  const k = easeOutCubic(t / RESULT_SECONDS);
  switch (lit) {
    case 'win':
      return { ...REST, forward: lerp(0.55, 0.2, k), lift: 0.7 * k, scale: lerp(1, 1.18, k) };
    case 'loss':
      return { ...REST, forward: lerp(0.55, 0, k), lift: -0.2 * k, scale: lerp(1, 0.88, k) };
    case 'none':
      return { ...REST, forward: 0.55 };
  }
}

/**
 * Which clip a hand is in, from the pose it had and the pose it now has.
 *
 * - `reveal`: the pick just became public (`shown` false → true).
 * - `result`: the hand was lit as a winner or a loser.
 * - `settle`: anything else — a new cycle, a seal — eases back to the seat.
 */
export type Clip = 'intro' | 'reveal' | 'result' | 'settle';

export interface ClipInput {
  readonly shown: boolean;
  readonly lit: 'win' | 'loss' | 'none';
}

export function clipFor(previous: ClipInput | null, next: ClipInput): Clip {
  if (previous === null) return 'intro';
  if (!previous.shown && next.shown) return 'reveal';
  if (next.lit !== 'none' && previous.lit !== next.lit) return 'result';
  return 'settle';
}

/** A clip's length; past it, the clip is at rest. */
export function clipSeconds(clip: Clip): number {
  switch (clip) {
    case 'intro':
      return INTRO_SECONDS;
    case 'reveal':
      return REVEAL_SECONDS;
    case 'result':
      return RESULT_SECONDS;
    case 'settle':
      return RESULT_SECONDS;
  }
}

/**
 * The frame of `clip` at `t` seconds for a hand lit `lit`. `settle` eases from
 * wherever the hand was (`from`) back to its seat. Under reduced motion the
 * scene passes `t = Infinity`, which every clip answers with its rest frame.
 */
export function motionAt(
  clip: Clip,
  t: number,
  seat: 'me' | 'opponent',
  lit: 'win' | 'loss' | 'none',
  from: HandMotion = REST,
): HandMotion {
  switch (clip) {
    case 'intro':
      return introMotion(t, seat);
    case 'reveal':
      return t >= REVEAL_SECONDS && lit !== 'none' ? resultMotion(0, lit) : revealMotion(t);
    case 'result':
      return resultMotion(t, lit);
    case 'settle': {
      const k = easeOutCubic(t / RESULT_SECONDS);
      return {
        lift: lerp(from.lift, 0, k),
        forward: lerp(from.forward, 0, k),
        scale: lerp(from.scale, 1, k),
        tilt: lerp(from.tilt, 0, k),
        flash: 0,
      };
    }
  }
}
