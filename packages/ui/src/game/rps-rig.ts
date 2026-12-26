/**
 * What moves an `RpsCharacter` (TASK-298, PRD §12 q1502).
 *
 * Every channel — where the glove is, how squashed, how big, each finger's
 * reach and angle, where the eyes look — is a damped spring. An act only moves
 * the targets, so every act starts from the pose the last one left and nothing
 * snaps to a first frame. Fingers and face trail the body; breath and sway run
 * on periods that never line up; a blink is not a clock; faces cross-fade.
 *
 * It writes attributes and `style` on the drawing's `data-part`s and nothing
 * else: no React state per frame, no timers, no network, and no idea who won.
 * Whoever owns it calls {@link RpsRig.step}. Never created under reduced
 * motion, where the drawing's own pose already reads.
 */

import {
  fingerShape,
  palmPath,
  RPS_HAND_POSE,
  thumbTransform,
  type RpsHandKind,
} from '@jeiger/contracts';

import {
  BOUT_CLINCH_S,
  BOUT_S,
  BOUT_SIZE,
  RPS_BOUT,
  RPS_MOVES,
  type Keys,
  type RpsBlow,
} from './rps-bout.js';
import { RPS_FACE, type RpsFacePart, type RpsCharacterMood } from './rps-character.js';
import { RPS_SKIN } from './rps-hand-pose.js';

export type RpsRigAct =
  /** Standing about; an arena seat now and then does its sign's own hello. */
  | 'rest'
  /** Pressed or hovered: crouched, about to go. */
  | 'hop'
  /** Chosen: two gulps of air to twice its size, then waving. */
  | 'swell'
  /** Not chosen, or sealed: asleep on its feet. */
  | 'doze'
  /** "Rock, paper, scissors": three jumps, bigger each time. */
  | 'pump'
  /** The throw, the bout (`rps-bout.ts`), then swelling to bursting. */
  | 'fight'
  /** The winner, up out of the smoke. */
  | 'emerge'
  | 'win'
  | 'lose'
  /** Nobody won: they bounce apart and look at each other. */
  | 'draw'
  /** Burst: not on screen. */
  | 'gone';

export interface RpsRigOptions {
  /** A pick tile: it swells in place, then settles a little bigger than it was. */
  readonly tile?: boolean;
  /** Drawn mirrored, so "left" for the eyes is the other way. */
  readonly mirrored?: boolean;
  /** Leads in the bout. */
  readonly first?: boolean;
  /** Where its eyes rest, each -1..1: an arena seat watches the other one. */
  readonly gaze?: readonly [x: number, y: number];
}

type Channel = [position: number, velocity: number];

const TAU = Math.PI * 2;
const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const mix = (a: number, b: number, t: number): number => a + (b - a) * t;

/** A number that is different for every `n` and the same every time. */
const scatter = (n: number): number => {
  const s = Math.sin(n * 127.1) * 43_758.5453;
  return s - Math.floor(s);
};

/** Eased steps between (time, value) pairs, held at both ends. */
function track(t: number, keys: Keys): number {
  let [fromAt, from] = keys[0] ?? [0, 0];
  if (t <= fromAt) return from;
  for (const [at, value] of keys) {
    if (t < at) {
      const p = (t - fromAt) / (at - fromAt);
      return mix(from, value, p * p * (3 - 2 * p));
    }
    fromAt = at;
    from = value;
  }
  return from;
}

/** Everything an act may ask for in one frame, before the springs smooth it. */
interface Target {
  x: number;
  y: number;
  /** Height over width: under 1 is squashed. */
  squash: number;
  lean: number;
  /** How big, as a multiple of its own size. */
  grow: number;
  /** Cheeks full of air. */
  puff: number;
  /** How quickly the springs follow, in cycles a second. */
  hz: number;
  mood: RpsCharacterMood;
  /** Mouth a small "o", eyes wide. */
  gasp: boolean;
  /** Fingers busy: paper flutters, scissors snip. */
  busy: number;
  shades: number;
  stars: number;
  snore: number;
  /** Boxing: thumb tucked in, light on its feet. */
  guard: number;
  /** Which foot is up, -1..1. */
  step: number;
  /** How far the thumb has shot out, in the drawing's units. */
  punch: number;
  /** How far the front leg is out, 0..1. */
  kick: number;
}

const FACE_PARTS: readonly RpsFacePart[] = [
  'eyes-open',
  'eyes-happy',
  'eyes-shut',
  'eyes-x',
  'mouth-smile',
  'mouth-open',
  'mouth-sad',
  'mouth-o',
];

/** One beat of the pump: "rock", "paper", "scissors". */
export const RIG_BEAT_S = 0.4;
/** The throw inside `fight`, before the bout starts. */
export const RIG_THROW_S = 0.42;

let made = 0;

export class RpsRig {
  act: RpsRigAct = 'rest';
  /** How big this act wants it, as a multiple; `swell` and `pump` drive their own. */
  size = 1;
  /** How big it is drawn right now. */
  scale = 1;
  /** Straining towards bursting, 0..1. */
  glow = 0;
  /** True when nobody will win this cycle: it does not strain to burst. */
  drawn = false;
  /** Pulled by a pointer, in the drawing's units. */
  drag: { readonly x: number; readonly y: number } | null = null;

  private kind: RpsHandKind;
  private mood: RpsCharacterMood = 'idle';
  private readonly seed: number;
  private time: number;
  private since = 0;
  private startled = 0;
  private blinks = 0;
  private blinkAt: number;
  private pointer: readonly [number, number] | null = null;
  private readonly channels = new Map<string, Channel>();
  private readonly shown = new Map<string, number>();
  private readonly one = new Map<string, SVGElement>();
  private readonly fingers: SVGElement[];
  private readonly legs: SVGElement[];
  private readonly shoes: SVGElement[];
  private readonly eyes: SVGElement[];
  private readonly pupils: SVGElement[];
  private readonly stars: SVGElement[];
  private readonly snores: SVGElement[];

  constructor(
    private readonly svg: SVGSVGElement,
    kind: RpsHandKind,
    private readonly options: RpsRigOptions = {},
  ) {
    made += 1;
    this.seed = made * 17.3;
    this.time = this.seed;
    this.blinkAt = this.time + 0.6 + scatter(this.seed) * 3;
    this.kind = kind;
    const all = (selector: string): SVGElement[] => [...svg.querySelectorAll<SVGElement>(selector)];
    for (const el of all('[data-part]')) this.one.set(el.dataset['part'] ?? '', el);
    this.fingers = all('[data-part="finger"]').toSorted(
      (a, b) => Number(a.dataset['i']) - Number(b.dataset['i']),
    );
    this.legs = all('[data-part="leg"]');
    this.shoes = all('[data-part="shoe"]');
    this.eyes = all('[data-part="eye"]');
    this.pupils = all('[data-part="pupil"]');
    this.stars = all('[data-part="stars"] > path');
    this.snores = all('[data-part="snore"] > text');
    this.paint(kind);
    const pose = RPS_HAND_POSE[kind];
    pose.fingers.forEach(([extension, angle], i) => {
      this.channels.set(`reach${i}`, [extension, 0]);
      this.channels.set(`angle${i}`, [angle, 0]);
    });
    this.channels.set('thumb', [pose.thumb, 0]);
    this.channels.set('squash', [1, 0]);
    this.channels.set('grow', [1, 0]);
    for (const part of FACE_PARTS) this.shown.set(part, RPS_FACE.idle.includes(part) ? 1 : 0);
  }

  /** Start an act (or keep it going), with a face and a sign. */
  set(act: RpsRigAct, mood: RpsCharacterMood, kind: RpsHandKind = this.kind): void {
    if (act !== this.act || kind !== this.kind) this.since = 0;
    this.act = act;
    this.mood = mood;
    if (kind !== this.kind) {
      this.kind = kind;
      this.paint(kind);
    }
  }

  /** Place a channel outright: only for something not on screen. */
  place(channel: 'x' | 'y' | 'lean' | 'grow', position: number, velocity = 0): void {
    this.channels.set(channel, [position, velocity]);
  }

  /** Poked: squashes, twists and looks surprised. */
  poke(): void {
    this.kick('squash', -7);
    this.kick('lean', (scatter(this.time) - 0.5) * 420);
    this.startled = 0.55;
  }

  /** Where the pointer is from its face, each -1..1; `null` lets it look about. */
  lookAt(at: readonly [number, number] | null): void {
    this.pointer = at;
  }

  /** Breathing where it stands: nothing worth a full frame rate. */
  get quiet(): boolean {
    return (
      (this.act === 'rest' || this.act === 'doze') &&
      this.drag === null &&
      this.pointer === null &&
      Math.abs(this.speed('grow')) < 0.05
    );
  }

  /** Advance by `dt` seconds (at most about 1/60) and draw. */
  step(dt: number): void {
    this.time += dt;
    this.since += dt;
    const target = this.target();
    if (this.act !== 'fight') this.glow *= Math.exp(-dt * 9);
    if (this.startled > 0) {
      this.startled -= dt;
      if (target.mood !== 'dizzy') {
        target.mood = 'idle';
        target.gasp = true;
      }
    }
    if (this.drag !== null) {
      target.x += this.drag.x;
      target.y += this.drag.y;
      target.lean += this.drag.x * 0.22;
      target.hz = 14;
      target.mood = 'idle';
      target.gasp = true;
    }
    this.draw(target, dt);
  }

  /* ----------------------------------------------------------- the acts */

  private target(): Target {
    const t = this.time;
    const a = this.since;
    const breath = Math.sin(t * 2.13) + 0.35 * Math.sin(t * 3.37 + 1);
    const sway = Math.sin(t * 0.91) + 0.6 * Math.sin(t * 1.47 + 2);
    const to: Target = {
      x: 0,
      y: 0,
      squash: 1 + 0.013 * breath,
      lean: 1.5 * sway,
      grow: this.size,
      puff: 0,
      hz: 7,
      mood: this.mood,
      gasp: false,
      busy: 0,
      shades: 0,
      stars: 0,
      snore: 0,
      guard: 0,
      step: 0,
      punch: 0,
      kick: 0,
    };
    switch (this.act) {
      case 'rest':
        if (this.options.gaze !== undefined) {
          const turn = (t * 0.19 + this.seed) % 1;
          if (turn < 0.3) this.hello(to, Math.sin((turn / 0.3) * Math.PI) * 0.8);
        }
        break;
      case 'hop':
        to.squash = 0.86;
        to.hz = 9;
        break;
      case 'swell':
        this.swell(to, a);
        break;
      case 'doze':
        to.squash = 0.93 + 0.022 * Math.sin(t * 1.5);
        to.lean = -6 + 1.4 * Math.sin(t * 0.77);
        to.snore = 1;
        break;
      case 'pump':
        this.pump(to, a);
        break;
      case 'fight':
        this.fight(to, a);
        break;
      case 'emerge':
        this.celebrate(to, a, true);
        break;
      case 'win':
        this.celebrate(to, a, false);
        break;
      case 'lose':
        to.x = track(a, LOSE_X);
        to.lean = track(a, LOSE_LEAN) + 5 * Math.sin(t * 2.7) * clamp(a - 0.6, 0, 1);
        to.squash = track(a, LOSE_SQUASH);
        to.stars = clamp(a * 4, 0, 1);
        to.hz = 6;
        break;
      case 'draw':
        to.lean = track(a, DRAW_LEAN);
        to.squash = track(a, DRAW_SQUASH);
        to.y = track(a, DRAW_Y);
        break;
      case 'gone':
        break;
    }
    return to;
  }

  /** Each sign's own hello: rock knocks, paper waves, scissors snip. */
  private hello(to: Target, much: number): void {
    const t = this.time;
    if (this.kind === 'rock') {
      const p = (t * 1.9) % 1;
      to.y -= 20 * much * Math.max(0, Math.sin(p * TAU));
      to.squash += 0.09 * much * Math.sin(p * TAU + 0.5);
      to.lean += 5 * much * Math.sin(t * 5.9);
    } else if (this.kind === 'paper') {
      to.lean += 15 * much * Math.sin(t * 7.4);
      to.x += 5 * much * Math.sin(t * 7.4 - 0.6);
    } else {
      to.busy = much;
      to.lean += 7 * much * Math.sin(t * 4.1);
      to.y -= 7 * much * Math.abs(Math.sin(t * 4.1));
    }
  }

  private swell(to: Target, a: number): void {
    to.grow = track(a, this.options.tile === true ? SWELL_TILE_GROW : SWELL_GROW);
    to.puff = track(a, SWELL_PUFF);
    to.squash = track(a, SWELL_SQUASH);
    to.hz = 9;
    this.hello(to, clamp((a - 0.55) / 0.3, 0, 1));
    if (a < 0.55) {
      to.mood = 'idle';
      to.gasp = true;
    }
  }

  private pump(to: Target, a: number): void {
    const beat = Math.min(2, Math.floor(a / RIG_BEAT_S));
    const p = a - beat * RIG_BEAT_S;
    const much = 1 + beat * 0.22;
    to.hz = 12;
    if (a < RIG_BEAT_S * 3) {
      to.y = much * track(p, PUMP_Y);
      to.squash = track(p, PUMP_SQUASH);
      to.lean = much * track(p, PUMP_LEAN);
    } else {
      // Drawn down before the throw, trembling.
      to.squash = 0.66;
      to.lean = -10 + Math.sin(a * 75) * 1.5;
      to.x = Math.sin(a * 83) * 2.5;
    }
    to.grow = ([1.33, 1.66, 2][beat] ?? 2) - (p < 0.12 ? 0.33 : 0);
    to.puff = track(p, PUMP_PUFF);
    to.gasp = true;
  }

  private fight(to: Target, a: number): void {
    to.grow = track(a, FIGHT_GROW);
    if (a < RIG_THROW_S) {
      to.hz = 13;
      to.y = track(a, THROW_Y);
      to.squash = track(a, THROW_SQUASH);
      to.lean = track(a, THROW_LEAN);
      to.gasp = true;
      return;
    }
    const s = a - RIG_THROW_S;
    const mine = this.options.first === true ? 'first' : 'second';
    // On its toes between blows: bouncing, swaying, leaning in.
    const beat = s * 4.7 + (mine === 'first' ? 0 : 1.3);
    to.hz = 11;
    to.guard = 1;
    to.step = Math.sin(beat);
    to.y = -9 * Math.abs(Math.sin(beat));
    to.squash = 1 + 0.05 * Math.sin(beat * 2 + 0.6);
    to.lean = 4 + 4 * Math.sin(beat * 0.5);
    to.x = 6 * Math.sin(beat * 0.5 + 0.8);
    for (const blow of RPS_BOUT) {
      const p = s - blow.at;
      if (p < 0 || p > 1) continue;
      if (blow.by === 'both' || blow.by === mine) this.throwBlow(to, blow, p);
      if (blow.by === mine) continue;
      if (blow.ducked === true) {
        to.squash *= track(p, DUCK_SQUASH);
        to.x += track(p, DUCK_X);
        to.gasp ||= p < 0.5;
      } else this.takeBlow(to, blow, p);
    }
    if (s > BOUT_CLINCH_S && !this.drawn) {
      const strain = clamp((s - BOUT_CLINCH_S) / (BOUT_S - BOUT_CLINCH_S), 0, 1);
      to.x = 6 + Math.sin(a * 70) * 4 * strain;
      to.y = 0;
      to.lean = 8 + Math.sin(a * 61) * 3 * strain;
      to.grow = mix(BOUT_SIZE, this.size + 0.3, strain * strain);
      to.puff = 34 * strain;
      to.squash = 1 - 0.06 * strain;
      to.punch = 0;
      to.kick = 0;
      to.mood = 'idle';
      to.gasp = true;
      this.glow = strain * strain * 0.9;
    }
  }

  private throwBlow(to: Target, blow: RpsBlow, p: number): void {
    const move = RPS_MOVES[blow.move];
    if (p >= move.lasts) return;
    to.x += track(p, move.x);
    to.y = to.y * 0.3 + track(p, move.y ?? STILL);
    to.lean += track(p, move.lean);
    to.squash *= track(p, move.squash ?? UPRIGHT);
    to.punch = track(p, move.punch ?? STILL);
    to.kick = track(p, move.kick ?? STILL);
    if (p > move.lands - 0.12) to.mood = 'happy';
  }

  /** Knocked back, and seeing crosses for a moment if it was a hard one. */
  private takeBlow(to: Target, blow: RpsBlow, p: number): void {
    const { hit, lands } = RPS_MOVES[blow.move];
    const q = p - lands - 0.03;
    if (q <= 0 || q >= 0.55) return;
    const much = track(q, KNOCK);
    to.x += hit.x * much;
    to.lean += hit.lean * much;
    to.y += (hit.lift ?? 0) * Math.sin(Math.PI * clamp(q / 0.45, 0, 1));
    to.squash *= 1 - hit.squash * track(q, KNOCK_SQUASH);
    to.mood = hit.stuns === true && q < 0.32 ? 'dizzy' : 'idle';
    to.gasp = true;
  }

  /** The winner's bouncing, which calms down; `emerge` first climbs out of the smoke. */
  private celebrate(to: Target, a: number, fromSmoke: boolean): void {
    if (fromSmoke && a < 0.5) {
      to.y = track(a, EMERGE_Y);
      to.squash = track(a, EMERGE_SQUASH);
      to.hz = 9;
      return;
    }
    const s = fromSmoke ? a - 0.5 : a;
    const p = (s % 0.62) / 0.62;
    const side = Math.floor(s / 0.62) % 2 === 0 ? 1 : -1;
    const much = track(s, WIN_CALMS);
    to.y = -42 * much * Math.sin(Math.PI * clamp((p - 0.18) / 0.7, 0, 1));
    to.squash = mix(1, track(p, WIN_SQUASH), much);
    to.lean = 9 * side * much * Math.sin(Math.PI * p);
    to.hz = 11;
    to.busy = much;
    to.shades = a > 0.85 ? 1 : 0;
  }

  /* -------------------------------------------------------- the drawing */

  private draw(to: Target, dt: number): void {
    const { hz } = to;
    const held = this.drag !== null;
    const x = this.spring('x', to.x, hz, held ? 0.8 : 0.5, dt);
    const y = this.spring('y', to.y, hz, held ? 0.8 : 0.62, dt);
    const squash = clamp(this.spring('squash', to.squash, hz * 1.05, 0.42, dt), 0.5, 1.6);
    const lean = this.spring('lean', to.lean, hz * 0.8, 0.42, dt);
    this.scale = Math.max(0, this.spring('grow', to.grow, 4.6, 0.36, dt));
    const puff = this.spring('puff', to.puff, 7, 0.3, dt);
    const [vx, vy, vLean] = [this.speed('x'), this.speed('y'), this.speed('lean')];

    if (this.options.tile === true) this.svg.style.transform = `scale(${this.scale.toFixed(4)})`;
    this.svg.style.filter =
      this.glow > 0.02 ? `brightness(${(1 + this.glow * 0.3).toFixed(3)})` : '';

    // Growing fast fattens the palm, shrinking fast thins it.
    const swell = puff + clamp(this.speed('grow') * 1.1, -9, 12);
    this.attr('palm', 'd', palmPath(swell));
    this.attr('rim', 'transform', `translate(${(swell * 0.8).toFixed(2)} 0)`);

    const up = Math.min(0, y);
    const air = clamp(-up / 22, 0, 1);
    const wide = Math.sqrt(1 / squash);
    this.attr('shadow', 'rx', (62 * (1 - air * 0.35) * wide).toFixed(2));
    this.attr('shadow', 'cx', (120 + x).toFixed(2));
    this.attr('shadow', 'opacity', (0.38 - 0.2 * air).toFixed(3));

    const lagY = this.spring('lagY', clamp(-vy * 0.018, -16, 16), 6, 0.35, dt);
    const lagX = this.spring('lagX', clamp(-vx * 0.02 - vLean * 0.03, -12, 12), 6, 0.35, dt);
    this.attr(
      'body',
      'transform',
      `translate(${(120 + x).toFixed(2)} ${(238 + y + Math.max(0, y) * 0.2).toFixed(2)}) ` +
        `rotate(${lean.toFixed(2)}) scale(${wide.toFixed(4)} ${squash.toFixed(4)}) translate(-120 -238)`,
    );
    const guard = this.spring('guard', to.guard, 5, 1, dt);
    const kick = this.spring('kick', to.kick, 15, 0.62, dt);
    const step = guard * to.step;
    this.drawLegs({ x, y, up, air, squash, wide, lean, lagY, vy, guard, kick, step });
    this.drawFingers(to, lagX, lagY, dt);
    this.drawFace(to, lagX, lagY, dt);
    this.drawExtras(to, x, y, lean, dt);
  }

  /** The feet stay planted for small moves, trail on a jump, step in a bout, and kick. */
  private drawLegs(b: {
    x: number;
    y: number;
    up: number;
    air: number;
    squash: number;
    wide: number;
    lean: number;
    lagY: number;
    vy: number;
    guard: number;
    kick: number;
    step: number;
  }): void {
    [-24, 24].forEach((off, i) => {
      const side = i === 0 ? -1 : 1;
      let footX = 120 + off * (1.08 + 0.2 * b.guard) + b.x * Math.max(b.air, b.guard * 0.5);
      let footY =
        270 + b.up * 0.86 + b.lagY * 0.5 * b.air - 9 * Math.max(0, side * b.step) * (1 - b.air);
      // Off the ground the toes turn out, more on the way down.
      let toe = side * b.air * (7 + clamp(b.vy * 0.015, -5, 9));
      // The front leg kicks: the foot goes out to the other one, sole first.
      const out = i === 1 ? b.kick : 0;
      footX = mix(footX, 120 + b.x + 118, out);
      footY = mix(footY, 182 + b.y, out);
      toe = mix(toe, -80, out);
      const turned = (toe * Math.PI) / 180;
      const ankleX = footX + Math.sin(turned) * 18;
      const ankleY = footY - Math.cos(turned) * 18;
      const hipX = 120 + off * 0.8 * b.wide + b.x + b.lean * 0.3;
      const hipY = 238 - 24 * b.squash + b.y;
      const kneeX = (hipX + ankleX) / 2 + side * 5 * (1.3 - b.squash) * 4;
      const kneeY = (hipY + ankleY) / 2 + 12 * out;
      this.legs[i]?.setAttribute(
        'd',
        `M${hipX.toFixed(2)} ${hipY.toFixed(2)} Q${kneeX.toFixed(2)} ${kneeY.toFixed(2)} ` +
          `${ankleX.toFixed(2)} ${ankleY.toFixed(2)}`,
      );
      this.shoes[i]?.setAttribute(
        'transform',
        `translate(${footX.toFixed(2)} ${footY.toFixed(2)}) rotate(${toe.toFixed(2)})`,
      );
    });
  }

  private drawFingers(to: Target, lagX: number, lagY: number, dt: number): void {
    const t = this.time;
    const { kind } = this;
    const pose = RPS_HAND_POSE[kind];
    const limp = this.act === 'lose' && this.since > 0.15;
    const droop = limp ? -0.3 : this.act === 'doze' ? -0.22 : 0;
    const snip = kind === 'scissors' ? 1 - to.busy * (0.5 + 0.5 * Math.sin(t * 15)) * 0.85 : 1;
    pose.fingers.forEach(([extension, angle], i) => {
      const out = extension > 0;
      const reach = this.spring(
        `reach${i}`,
        extension + (out ? droop : 0) + extension * clamp(-lagY * 0.012, -0.15, 0.15),
        6.2 + i * 0.35,
        0.38,
        dt,
      );
      const flutter = kind === 'paper' ? to.busy * 8 * Math.sin(t * 11 + i * 0.9) : 0;
      const idle = 1.6 * Math.sin(t * (1.1 + i * 0.23) + i * 2) * (out ? 1 : 0.3);
      const splay = limp && out ? (i - 1.5) * 13 : 0;
      const turn =
        this.spring(
          `angle${i}`,
          angle * (out ? snip : 1) + flutter + idle + splay,
          5 + i * 0.3,
          0.33,
          dt,
        ) +
        lagX * 1.1 * (out ? 1 : 0.2) * (1 + i * 0.12);
      const shape = fingerShape(i, reach, turn);
      const finger = this.fingers[i];
      const [bone, shine] = [finger?.firstElementChild, finger?.lastElementChild];
      finger?.setAttribute('transform', shape.transform);
      bone?.setAttribute('y', shape.y.toFixed(2));
      bone?.setAttribute('height', shape.height.toFixed(2));
      shine?.setAttribute('y', shape.shineY.toFixed(2));
      shine?.setAttribute('height', shape.shineHeight.toFixed(2));
    });
    const wag =
      kind === 'paper' ? 3 * Math.sin(t * 1.7) + to.busy * 11 * Math.sin(t * 12) : lagY * 0.4;
    // In a bout every sign tucks its thumb in, and punches with it.
    const thumb = this.spring('thumb', to.guard > 0 ? TUCKED : pose.thumb + wag, 6, 0.42, dt);
    const punch = this.spring('punch', to.punch, 15, 0.6, dt);
    this.attr(
      'thumb',
      'transform',
      `translate(${punch.toFixed(2)} ${(punch * -0.35).toFixed(2)}) ${thumbTransform(thumb)}`,
    );
  }

  /** The face rides the body, late, and looks where something is. */
  private drawFace(to: Target, lagX: number, lagY: number, dt: number): void {
    const [lookX, lookY] = this.look();
    const eyeX = this.spring('eyeX', lookX * 6.5, 9, 0.8, dt);
    const eyeY = this.spring('eyeY', lookY * 6.5, 9, 0.8, dt);
    const faceX = this.spring('faceX', lookX * 7 + lagX * 0.5, 4.5, 0.55, dt);
    const faceY = this.spring('faceY', lookY * 5 + lagY * 0.55, 4.5, 0.5, dt);
    this.attr('face', 'transform', `translate(${faceX.toFixed(2)} ${(faceY - 10).toFixed(2)})`);

    if (this.time > this.blinkAt + 0.16) {
      this.blinks += 1;
      const r = scatter(this.blinks + this.seed);
      // Now and then a double blink; otherwise 1.4 to 5.6 seconds.
      this.blinkAt = this.time + (r < 0.18 ? 0.14 : 1.4 + r * 4.2);
    }
    const shut = Math.sin(Math.PI * clamp((this.time - this.blinkAt) / 0.15, 0, 1)) * 0.94;
    const open = to.gasp ? 1.13 : 1;
    for (const eye of this.eyes) {
      eye.setAttribute(
        'transform',
        `translate(${eye.dataset['x'] ?? 120} 148) scale(${open} ${((1 - shut) * open).toFixed(3)})`,
      );
    }
    for (const pupil of this.pupils) {
      pupil.setAttribute(
        'transform',
        `translate(${eyeX.toFixed(2)} ${eyeY.toFixed(2)}) scale(${to.gasp ? 0.84 : 1})`,
      );
    }

    const wanted = RPS_FACE[to.mood];
    const gasping = to.gasp && to.mood === 'idle';
    for (const part of FACE_PARTS) {
      const on =
        part === 'mouth-o'
          ? gasping
          : wanted.includes(part) && !(gasping && part === 'mouth-smile');
      const was = this.shown.get(part) ?? 0;
      const now = was + ((on ? 1 : 0) - was) * (1 - Math.exp(-dt * 34));
      this.shown.set(part, now);
      const size = mix(0.55, 1, now);
      const middle = part.startsWith('eyes') ? 148 : 184;
      const el = this.one.get(part);
      el?.setAttribute('opacity', now.toFixed(3));
      el?.setAttribute(
        'transform',
        `translate(0 ${(middle * (1 - size)).toFixed(2)}) scale(1 ${size.toFixed(3)})`,
      );
    }
  }

  private drawExtras(to: Target, x: number, y: number, lean: number, dt: number): void {
    const t = this.time;
    const cool = this.spring('shades', to.shades, 3.4, 0.55, dt);
    this.attr('shades', 'opacity', clamp(cool * 3, 0, 1).toFixed(3));
    this.attr(
      'shades',
      'transform',
      `translate(0 ${(-150 * (1 - cool)).toFixed(2)}) rotate(${((1 - cool) * -22).toFixed(2)} 120 150)`,
    );

    const dazed = clamp(this.spring('stars', to.stars, 5, 0.8, dt), 0, 1.2);
    this.attr('stars', 'opacity', Math.min(1, dazed).toFixed(3));
    if (dazed > 0.01) {
      this.stars.forEach((star, i) => {
        const at = t * 3.1 + i * 1.571;
        const near = Math.sin(at);
        star.setAttribute(
          'transform',
          `translate(${(120 + x * 1.4 - lean * 1.1 + 72 * Math.cos(at)).toFixed(2)} ${(84 + y + near * 17).toFixed(2)}) ` +
            `scale(${((0.8 + 0.4 * near) * dazed).toFixed(3)}) rotate(${(t * 90 + i * 40).toFixed(1)})`,
        );
      });
    }

    const asleep = clamp(this.spring('snore', to.snore, 3, 1, dt), 0, 1);
    this.attr('snore', 'opacity', asleep.toFixed(3));
    if (asleep > 0.01) {
      this.snores.forEach((z, i) => {
        const p = (t * 0.42 + i / 3) % 1;
        z.setAttribute('font-size', (14 + p * 20).toFixed(1));
        z.setAttribute('x', (168 + p * 30 + 8 * Math.sin(p * 7 + i)).toFixed(1));
        z.setAttribute('y', (104 - p * 62).toFixed(1));
        z.setAttribute('opacity', Math.sin(Math.PI * p).toFixed(3));
      });
    }
  }

  /** The pointer if it is about; else a glance somewhere every couple of seconds. */
  private look(): readonly [number, number] {
    if (this.pointer !== null) {
      return [this.options.mirrored === true ? -this.pointer[0] : this.pointer[0], this.pointer[1]];
    }
    const glance = Math.floor(this.time / 1.9 + this.seed);
    const home = this.options.gaze ?? [0, 0];
    if (scatter(glance) < (this.options.gaze === undefined ? 0.5 : 0.7)) return home;
    return [(scatter(glance + 9) - 0.5) * 1.3, (scatter(glance + 5) - 0.5) * 0.9];
  }

  /* ------------------------------------------------------------ plumbing */

  private spring(name: string, target: number, hz: number, damping: number, dt: number): number {
    let channel = this.channels.get(name);
    if (channel === undefined) {
      channel = [target, 0];
      this.channels.set(name, channel);
    }
    const w = hz * TAU;
    const h = dt / 2;
    for (let i = 0; i < 2; i += 1) {
      channel[1] += (w * w * (target - channel[0]) - 2 * damping * w * channel[1]) * h;
      channel[0] += channel[1] * h;
    }
    return channel[0];
  }

  private speed(name: string): number {
    return this.channels.get(name)?.[1] ?? 0;
  }

  private kick(name: string, velocity: number): void {
    const channel = this.channels.get(name);
    if (channel === undefined) this.channels.set(name, [0, velocity]);
    else channel[1] += velocity;
  }

  private attr(part: string, name: string, value: string): void {
    this.one.get(part)?.setAttribute(name, value);
  }

  private paint(kind: RpsHandKind): void {
    this.svg.dataset['kind'] = kind;
    for (const [name, value] of Object.entries(RPS_SKIN[kind])) {
      this.svg.style.setProperty(name, value);
    }
    this.attr('creases', 'opacity', kind === 'rock' ? '0.55' : '0.22');
  }
}

/* ------------------------------------------- the acts' (seconds, value) pairs */

const SWELL_GROW: Keys = [
  [0, 1],
  [0.07, 0.86],
  [0.2, 1.45],
  [0.3, 1.36],
  [0.46, 2.08],
  [0.6, 2],
];
/** A tile swells far less: the arena's own character is the one that fills the room. */
const SWELL_TILE_GROW: Keys = [
  [0, 1],
  [0.07, 0.86],
  [0.2, 1.22],
  [0.3, 1.16],
  [0.46, 1.34],
  [1.1, 1.3],
  [1.4, 1.1],
];
const SWELL_PUFF: Keys = [
  [0, 0],
  [0.18, 20],
  [0.3, 8],
  [0.46, 30],
  [0.8, 0],
];
const SWELL_SQUASH: Keys = [
  [0, 1],
  [0.07, 0.74],
  [0.2, 1.12],
  [0.3, 0.92],
  [0.46, 1.1],
  [0.6, 0.94],
  [0.75, 1],
];
const PUMP_Y: Keys = [
  [0, 0],
  [0.07, 0],
  [0.2, -62],
  [0.27, -60],
  [0.36, 0],
  [0.4, 0],
];
const PUMP_SQUASH: Keys = [
  [0, 0.86],
  [0.07, 0.76],
  [0.16, 1.17],
  [0.25, 1],
  [0.33, 1.14],
  [0.38, 0.76],
  [0.4, 0.8],
];
const PUMP_LEAN: Keys = [
  [0, 0],
  [0.2, -13],
  [0.27, -12],
  [0.37, 7],
  [0.4, 3],
];
const PUMP_PUFF: Keys = [
  [0, 0],
  [0.18, 24],
  [0.4, 4],
];
const THROW_Y: Keys = [
  [0, 0],
  [0.02, 0],
  [0.15, -44],
  [0.24, -40],
  [0.4, 0],
];
const THROW_SQUASH: Keys = [
  [0, 0.75],
  [0.1, 1.26],
  [0.24, 1],
  [0.34, 1.1],
  [0.41, 0.8],
];
const THROW_LEAN: Keys = [
  [0, -10],
  [0.13, 6],
  [0.4, 0],
];
/** The thumb across the palm, as rock holds it. */
const TUCKED = 82;
const STILL: Keys = [[0, 0]];
const UPRIGHT: Keys = [[0, 1]];
const FIGHT_GROW: Keys = [
  [0.3, 2],
  [0.62, BOUT_SIZE],
];
const DUCK_SQUASH: Keys = [
  [0.04, 1],
  [0.18, 0.56],
  [0.36, 0.6],
  [0.5, 1],
];
const DUCK_X: Keys = [
  [0.04, 0],
  [0.18, -16],
  [0.5, 0],
];
const KNOCK: Keys = [
  [0, 0.2],
  [0.07, 1],
  [0.2, 0.72],
  [0.5, 0],
];
const KNOCK_SQUASH: Keys = [
  [0, 1],
  [0.12, 0.3],
  [0.24, -0.4],
  [0.42, 0],
];
const EMERGE_Y: Keys = [
  [0, 40],
  [0.24, -70],
  [0.46, 0],
];
const EMERGE_SQUASH: Keys = [
  [0, 1.35],
  [0.24, 1.1],
  [0.42, 1.12],
  [0.49, 0.7],
];
const WIN_CALMS: Keys = [
  [0, 1],
  [2.6, 0.35],
  [4.5, 0.12],
];
const WIN_SQUASH: Keys = [
  [0, 0.8],
  [0.12, 0.78],
  [0.3, 1.15],
  [0.55, 1],
  [0.8, 1.08],
  [0.92, 0.82],
  [1, 0.8],
];
const LOSE_X: Keys = [
  [0, 6],
  [0.12, -26],
  [0.5, -16],
];
const LOSE_LEAN: Keys = [
  [0, 0],
  [0.12, -24],
  [0.4, 8],
  [0.75, -11],
];
const LOSE_SQUASH: Keys = [
  [0, 0.8],
  [0.12, 1.08],
  [0.5, 0.84],
  [1, 0.88],
];
const DRAW_LEAN: Keys = [
  [0, 0],
  [0.2, 12],
  [0.6, 12],
  [0.8, -8],
  [1.2, -8],
  [1.5, 0],
];
const DRAW_SQUASH: Keys = [
  [0, 0.8],
  [0.2, 1.05],
  [0.6, 1],
  [0.7, 0.9],
  [0.85, 1.05],
  [1, 1],
];
const DRAW_Y: Keys = [
  [0, 0],
  [0.62, 0],
  [0.75, -22],
  [0.92, 0],
];

/* ----------------------------------------------------------- one frame loop */

const LONGEST_STEP = 1 / 90;
/**
 * The least time between two drawn frames. A 120 or 165 Hz screen offers more
 * frames than a character needs, and redrawing in all of them is what makes an
 * integrated GPU miss them.
 */
export const FRAME_GAP_MS = 13;
/** Standing about on a tile, a character is drawn half as often. */
const QUIET_GAP_MS = 30;
/** Each moving rig and when it was last drawn. */
const running = new Map<RpsRig, number>();
let frameId = 0;

/** Split a slow frame into steps the springs stay stable over. */
export function stepRigs(rigs: Iterable<RpsRig>, dt: number): void {
  const steps = Math.max(1, Math.ceil(dt / LONGEST_STEP));
  for (const rig of rigs) for (let i = 0; i < steps; i += 1) rig.step(dt / steps);
}

function frame(now: number): void {
  for (const [rig, drawnAt] of running) {
    const waited = drawnAt === 0 ? 1_000 / 60 : now - drawnAt;
    if (waited < (rig.quiet ? QUIET_GAP_MS : FRAME_GAP_MS)) continue;
    running.set(rig, now);
    stepRigs([rig], Math.min(0.1, waited / 1_000));
  }
  frameId = running.size > 0 ? requestAnimationFrame(frame) : 0;
}

/** Keep a rig moving until the returned function is called; one loop for all of them. */
export function runRig(rig: RpsRig): () => void {
  running.set(rig, 0);
  if (frameId === 0) frameId = requestAnimationFrame(frame);
  return () => {
    running.delete(rig);
  };
}
