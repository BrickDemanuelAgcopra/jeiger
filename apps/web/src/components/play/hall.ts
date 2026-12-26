/**
 * The hall the two hands play in (TASK-298, TASK-300; PRD §12 q1502): a dark
 * studio with a round stage, three rings of light running back behind it, and
 * everything that flies about in it.
 *
 * It is quiet on purpose. The room is near black and takes its colour only from
 * light — a wash behind each seat, a pool at its feet, the rings and the stage's
 * edge — so the two characters are the brightest things in it.
 *
 * It looks 3D because it is laid out in 3D: every point is a place — x to the
 * right, y up, z away — put through one perspective camera (`project`), so the
 * camera can lean and the whole room moves as a room. It is painted on two 2D
 * canvases, one behind the characters and one in front, because the characters
 * are DOM drawings standing between them; that is also why it is not a WebGL
 * scene, which could not put its smoke in front of an SVG and its floor behind.
 *
 * The colours are the arena's: each half of the room is lit by that seat's own
 * glow, and an equipped arena theme repaints the room. The ring on the platform
 * is the pick window, bound to the server's `closesAt` through the pose.
 *
 * It draws; it never decides. It is told that somebody won, never who should.
 */

import { RPS_HANDS } from '@jeiger/contracts';
import { RPS_HAND_POSE } from '@jeiger/ui';

export type Side = 'me' | 'opponent';

/** One half of the room: darkest to lightest. */
export interface Shades {
  readonly deep: string;
  readonly low: string;
  readonly mid: string;
  readonly high: string;
}

export interface HallLook {
  readonly me: Shades;
  readonly opponent: Shades;
  /** The dark everything fades into. */
  readonly ink: string;
  /** The floor where it meets the wall. */
  readonly dusk: string;
  /** The white of the lamps. */
  readonly light: string;
  readonly plinth: string;
  /** How much of the pick window is left, 0..1; `null` when none is open. */
  readonly ring: number | null;
  readonly ringColour: string;
}

type Point = readonly [x: number, y: number, scale: number];
type Channel = [position: number, velocity: number];

const TAU = Math.PI * 2;
/** The drawing's own units: the room is laid out for at least this much of them. */
const MIN_WIDTH = 400;
const MIN_HEIGHT = 560;
const FOCAL = 420;
const EYE = 2.3;
/** The platform's top, where both players stand. */
const STAGE_Y = 0.2;
const STAGE_Z = 4.6;
const STAGE_R = 2.05;
/** The rings of light behind the stage, far to near: how far back, and how bright. */
const RINGS = [
  [15, 0.16],
  [10.6, 0.34],
  [7.6, 1],
] as const;
const RING_R = 2.75;
/** A character at this depth is drawn at its own size. */
const SEAT_Z = 4.3;
const SEAT_SCALE = FOCAL / SEAT_Z;
/** Past this the two canvases together cost more than they show. */
const MOST_PIXELS = 1_600_000;

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const rand = (lo: number, hi: number): number => lo + Math.random() * (hi - lo);

interface Hand {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  readonly size: number;
  readonly sprite: number;
  turn: number;
  spin: number;
  flip: number;
  flipSpeed: number;
  life: number;
}

interface Puff {
  readonly x: number;
  readonly y: number;
  readonly vx: number;
  readonly vy: number;
  readonly size: number;
  readonly life: number;
  readonly colour: string;
  readonly shade: string;
  age: number;
}

export class Hall {
  private readonly channels = new Map<string, Channel>();
  private readonly places: Record<Side, readonly [x: number, z: number]> = {
    me: [-1, SEAT_Z],
    opponent: [1, 4.5],
  };
  private look: HallLook;
  private sprites: HTMLCanvasElement[] = [];
  private hands: Hand[] = [];
  private puffs: Puff[] = [];
  private shocks: { t: number; readonly size: number }[] = [];
  private ripples: { x: number; z: number; t: number; much: number }[] = [];
  private clock = 0;
  private flash = 0;
  private shake = 0;
  private raining = 0;
  private playing = false;
  /** Something was drawn on the front canvas last time. */
  private covered = false;
  /** The viewer's character is swollen: it stands a step further in. */
  private picking = false;
  private winner: Side | null = null;
  /** The view in the drawing's units, and css px per unit. */
  private width = MIN_WIDTH;
  private height = MIN_HEIGHT;
  private unit = 1;
  private horizon = 0;
  private lean = 0;

  private constructor(
    private readonly back: CanvasRenderingContext2D,
    private readonly front: CanvasRenderingContext2D,
    look: HallLook,
    private readonly calm: boolean,
  ) {
    this.look = look;
    this.sprites = signSprites(look);
  }

  /** `null` when this browser gives no 2D context: the caller draws the 2D arena. */
  static on(
    back: HTMLCanvasElement,
    front: HTMLCanvasElement,
    look: HallLook,
    calm: boolean,
  ): Hall | null {
    const [b, f] = [contextOf(back), contextOf(front)];
    return b === null || f === null ? null : new Hall(b, f, look, calm);
  }

  setLook(look: HallLook): void {
    const recoloured =
      look.me.mid !== this.look.me.mid || look.opponent.mid !== this.look.opponent.mid;
    this.look = look;
    if (recoloured) this.sprites = signSprites(look);
  }

  /** Fit the room to `width` × `height` css px. */
  resize(width: number, height: number): void {
    // Not laid out yet: dividing by nothing would leave every spring at NaN.
    if (width <= 0 || height <= 0) return;
    this.unit = Math.min(width / MIN_WIDTH, height / MIN_HEIGHT);
    this.width = width / this.unit;
    this.height = height / this.unit;
    const density = Math.min(
      2,
      globalThis.devicePixelRatio || 1,
      Math.sqrt(MOST_PIXELS / Math.max(1, width * height)),
    );
    for (const { canvas } of [this.back, this.front]) {
      canvas.width = Math.max(1, Math.round(width * density));
      canvas.height = Math.max(1, Math.round(height * density));
    }
    if (!this.playing) this.home();
    // Sizing a canvas empties it, and the next frame may be a while off.
    if (this.channels.size > 0) this.paint();
  }

  /** Both apart on the platform, the camera level. */
  home(picking = this.picking): void {
    this.picking = picking;
    this.playing = false;
    this.winner = null;
    const apart = clamp((this.width / MIN_WIDTH) * 0.98, 0.98, 1.5);
    this.places.me = [picking ? 0.24 - apart : -apart, SEAT_Z];
    this.places.opponent = [apart, 4.5];
  }

  /** Face to face, with room above them to grow. */
  square(): void {
    this.playing = true;
    this.winner = null;
    this.places.me = [-0.98, SEAT_Z];
    this.places.opponent = [0.98, SEAT_Z];
  }

  /** Bounced apart: nobody won. */
  apart(): void {
    this.places.me = [-1.15, 4.5];
    this.places.opponent = [1.15, 4.5];
  }

  /** The winner takes the middle and the room takes its colour. */
  crown(side: Side): void {
    this.places[side] = [0, 4.15];
    this.channels.set(`${side}X`, [0, 0]);
  }

  /** Both landed a beat of the pump. */
  stamp(hard: number): void {
    this.shake = 2 + hard * 2;
    for (const x of [-0.98, 0.98])
      this.ripples.push({ x, z: SEAT_Z, t: 0, much: 0.6 + hard * 0.5 });
  }

  /** The signs are out. */
  thrown(): void {
    this.flash = 0.35;
    this.shake = 6;
  }

  /** They touched: a few signs fly off and the floor jumps. */
  spark(hard: number): void {
    this.shake = 3.5 * hard;
    this.ripples.push({ x: 0, z: SEAT_Z, t: 0, much: hard });
    for (let i = 0; i < 7 * hard; i += 1) {
      const a = rand(0, TAU);
      this.toss(
        [0, 1.7, 4.2],
        [Math.cos(a) * rand(1.5, 3.5), rand(1, 4.5), Math.sin(a) * 1.5],
        0.27,
      );
    }
  }

  /** Both burst: smoke, two rings, and little signs that then rain. */
  explode(winner: Side): void {
    this.winner = winner;
    this.flash = 1;
    this.shake = 12;
    this.raining = 1.7;
    this.ripples.push({ x: 0, z: SEAT_Z, t: 0, much: 3 });
    this.shocks.push({ t: 0, size: 1 }, { t: -0.09, size: 1.7 });
    for (const x of [-0.8, 0.8]) {
      for (let i = 0; i < 17; i += 1) {
        const [a, e, v] = [rand(0, TAU), rand(-0.4, 1.3), rand(2.5, 8)];
        const flat = Math.cos(e) * v;
        this.toss(
          [x, 1.6, SEAT_Z],
          [Math.cos(a) * flat * 0.7, Math.sin(e) * v + 2.5, Math.sin(a) * flat * 0.55],
          rand(0.2, 0.4),
        );
      }
    }
    const { me, opponent, light } = this.look;
    const smoke = [
      [light, opponent.high],
      [me.high, me.mid],
      [opponent.high, opponent.mid],
    ] as const;
    for (let i = 0; i < 34; i += 1) {
      const [a, d] = [rand(0, TAU), rand(0.1, 1.5)];
      const [colour, shade] = smoke[i % 3] ?? smoke[0];
      this.puffs.push({
        x: Math.cos(a) * d * 1.15,
        y: 1.55 + Math.sin(a) * d,
        vx: Math.cos(a) * rand(0.6, 2.2),
        vy: Math.sin(a) * rand(0.5, 1.7) + 0.5,
        size: rand(0.4, 0.85),
        life: rand(0.55, 1.05),
        colour,
        shade,
        age: -rand(0, 0.07),
      });
    }
  }

  /** Whether anything is flying, rippling or moving house. */
  get busy(): boolean {
    return (
      this.playing ||
      this.hands.length > 0 ||
      this.ripples.length > 0 ||
      [...this.channels].some(([name, [, speed]]) => name !== 'lean' && Math.abs(speed) > 0.02)
    );
  }

  /** Where a seat's feet are, in css px, and how big a character stands there. */
  seat(side: Side): { x: number; y: number; scale: number } {
    const [x, z] = this.places[side];
    const [px, py, k] = this.project(this.at(`${side}X`, x), STAGE_Y, this.at(`${side}Z`, z));
    const [sx, sy] = this.shaken();
    return {
      x: (px + sx) * this.unit,
      y: (py + sy) * this.unit,
      scale: (k / SEAT_SCALE) * this.unit,
    };
  }

  /** Move by `dt` seconds and, unless told not to, paint. `lean`: the pointer, -0.7..0.7 across. */
  frame(dt: number, lean: number, paint = true): void {
    this.clock += dt;
    this.settle(dt, lean);
    this.move(dt);
    if (paint) this.paint();
  }

  /* ------------------------------------------------------------ movement */

  private settle(dt: number, lean: number): void {
    // Feet sit a sixth of the way up, lower once both have grown.
    const feet = this.playing ? this.height - 86 : this.height * 0.84;
    const horizon = feet - (EYE - STAGE_Y) * SEAT_SCALE;
    this.horizon = this.spring('horizon', horizon, 1.5, 0.8, dt);
    const drift = this.calm ? 0 : lean * 0.75 + 0.2 * Math.sin(this.clock * 0.43);
    this.lean = this.spring('lean', drift, 1.2, 1, dt);
    this.spring('seam', this.winner === null ? 0 : this.winner === 'me' ? 40 : -40, 1.6, 0.75, dt);
    for (const side of ['me', 'opponent'] as const) {
      const [x, z] = this.places[side];
      this.spring(`${side}X`, x, 2.2, 0.62, dt);
      this.spring(`${side}Z`, z, 2.2, 0.9, dt);
    }
    this.flash *= Math.exp(-dt * 9);
    this.shake *= Math.exp(-dt * 7);
  }

  private move(dt: number): void {
    for (const ripple of this.ripples) ripple.t += dt;
    this.ripples = this.ripples.filter((ripple) => ripple.t < 1.3);
    for (const shock of this.shocks) shock.t += dt;
    this.shocks = this.shocks.filter((shock) => shock.t < 0.55);
    for (const puff of this.puffs) puff.age += dt;
    this.puffs = this.puffs.filter((puff) => puff.age < puff.life);

    if (this.raining > 0) {
      this.raining -= dt;
      const across = (this.width / MIN_WIDTH) * 2.6;
      if (Math.random() < dt * 11) {
        this.toss(
          [rand(-across, across), rand(5, 6.4), rand(3, 7.5)],
          [rand(-0.3, 0.3), -0.5, 0],
          rand(0.2, 0.36),
        );
      }
    }
    const drag = Math.exp(-dt * 1.15);
    for (const hand of this.hands) {
      hand.life -= dt;
      hand.vy = Math.max(hand.vy - 9 * dt, -3.1);
      hand.vx *= drag;
      hand.vz *= drag;
      hand.x += (hand.vx + Math.sin(hand.flip) * 0.35) * dt;
      hand.y += hand.vy * dt;
      hand.z += hand.vz * dt;
      hand.turn += hand.spin * dt;
      hand.flip += hand.flipSpeed * dt;
      if (hand.y < 0.18 && hand.vy < 0) {
        // Bounces off the floor, tumbling less each time.
        hand.y = 0.18;
        hand.vy *= -0.48;
        hand.vx *= 0.6;
        hand.spin *= 0.5;
        hand.flipSpeed *= 0.6;
      }
    }
    this.hands = this.hands
      .filter((hand) => hand.life > 0 && hand.z > 1.2)
      .toSorted((a, b) => b.z - a.z);
  }

  private toss(
    [x, y, z]: readonly [number, number, number],
    [vx, vy, vz]: readonly [number, number, number],
    size: number,
  ): void {
    this.hands.push({
      x,
      y,
      z,
      vx,
      vy,
      vz,
      size,
      sprite: Math.floor(Math.random() * this.sprites.length),
      turn: rand(0, TAU),
      spin: rand(-7, 7),
      flip: rand(0, TAU),
      flipSpeed: rand(3, 8),
      life: rand(2.6, 4.2),
    });
  }

  /* ------------------------------------------------------------ painting */

  private project(x: number, y: number, z: number): Point {
    const k = FOCAL / z;
    return [this.width / 2 + (x - this.lean) * k, this.horizon + (EYE - y) * k, k];
  }

  private shaken(): readonly [number, number] {
    if (this.calm) return [0, 0];
    return [
      Math.sin(this.clock * 91) * this.shake * 0.6,
      Math.cos(this.clock * 77) * this.shake * 0.6,
    ];
  }

  private shadesAt(x: number): Shades {
    return x < this.at('seam', 0) ? this.look.me : this.look.opponent;
  }

  /** How much of its light a seat has, 0..2: the winner takes the other's. */
  private share(side: Side): number {
    const won = clamp(this.at('seam', 0) / 40, -1, 1);
    return side === 'me' ? 1 + won : 1 - won;
  }

  /** Left to right in both seats' colours, white where they meet. */
  private across(x: number, reach: number): CanvasGradient {
    const g = this.back.createLinearGradient(x - reach, 0, x + reach, 0);
    g.addColorStop(0, this.shadesAt(-0.5).mid);
    g.addColorStop(0.5, this.look.light);
    g.addColorStop(1, this.shadesAt(0.5).mid);
    return g;
  }

  /** A soft round light on the back canvas. */
  private light(x: number, y: number, rx: number, ry: number, colour: string, alpha: number): void {
    const { back: g } = this;
    if (alpha <= 0 || rx <= 0 || ry <= 0) return;
    g.save();
    g.translate(x, y);
    g.scale(1, ry / rx);
    const glow = g.createRadialGradient(0, 0, 0, 0, 0, rx);
    glow.addColorStop(0, colour);
    glow.addColorStop(1, clearOf(colour));
    g.globalAlpha = Math.min(1, alpha);
    g.fillStyle = glow;
    g.fillRect(-rx, -rx, rx * 2, rx * 2);
    g.restore();
  }

  private paint(): void {
    const { back, front } = this;
    const scale = back.canvas.width / this.width;
    for (const g of [back, front]) {
      g.setTransform(scale, 0, 0, scale, 0, 0);
      g.globalAlpha = 1;
    }
    // Left alone while it is empty: a canvas nobody touches costs nothing.
    const covering =
      this.hands.length > 0 || this.puffs.length > 0 || this.shocks.length > 0 || this.flash > 0.02;
    if (covering || this.covered) front.clearRect(0, 0, this.width, this.height);
    this.covered = covering;
    this.paintRoom();
    this.paintRings();
    this.paintStage();
    this.paintRipples();
    this.paintHands();
    this.paintBlast();
  }

  /** The wall, washed by each seat's light, and the floor it stands on. */
  private paintRoom(): void {
    const { back: g, look, width, height, horizon } = this;
    g.fillStyle = look.ink;
    g.fillRect(0, 0, width, height);
    const [sx, sy] = this.shaken();
    g.translate(sx, sy);
    const wide = Math.max(230, width * 0.36);
    for (const side of ['me', 'opponent'] as const) {
      // The winner's light comes in behind the winner.
      const off = 3.4 * (2 - Math.max(1, this.share(side)));
      const [x, y] = this.project(side === 'me' ? -off : off, 2.5, 9);
      this.light(x, y, wide, wide * 0.9, look[side].low, 0.27 * this.share(side));
    }
    // Where the wall meets the floor: only a glow, never a line.
    this.light(width / 2, horizon + 24, Math.max(260, width * 0.3), 74, look.dusk, 0.36);
    // The room ends in the dark of the page under it, not at an edge.
    const end = g.createLinearGradient(0, height - 130, 0, height - 6);
    end.addColorStop(0, clearOf(look.ink));
    end.addColorStop(1, look.ink);
    g.fillStyle = end;
    g.fillRect(-30, height - 130, width + 60, 160);
  }

  /** Three rings of light, one behind another, and each one's shine on the floor. */
  private paintRings(): void {
    const { back: g } = this;
    const breath = this.calm ? 1 : 0.94 + 0.06 * Math.sin(this.clock * 0.9);
    for (const [z, bright] of RINGS) {
      const [x, y, k] = this.project(0, RING_R, z);
      const radius = RING_R * k;
      g.strokeStyle = this.across(x, radius);
      for (const [thick, alpha] of [
        [26, 0.045],
        [13, 0.075],
        [5, 0.16],
        [1.6, 0.92],
      ] as const) {
        g.globalAlpha = alpha * bright * breath;
        g.lineWidth = (thick * k) / 55;
        g.beginPath();
        g.arc(x, y, radius, 0, TAU);
        g.stroke();
      }
      const floor = this.project(0, 0, z)[1];
      const shine = g.createLinearGradient(0, floor, 0, floor + radius * 0.7);
      shine.addColorStop(0, this.look.light);
      shine.addColorStop(1, clearOf(this.look.light));
      g.strokeStyle = shine;
      g.globalAlpha = 0.16 * bright;
      g.lineWidth = (3 * k) / 55;
      g.beginPath();
      g.ellipse(x, floor + radius * 0.5, radius, radius * 0.5, 0, 0, TAU);
      g.stroke();
    }
    g.globalAlpha = 1;
  }

  private paintStage(): void {
    const { back: g, look } = this;
    const flat = (EYE - STAGE_Y) / STAGE_Z;
    const ellipse = (y: number, radius: number): void => {
      const [x, py, k] = this.project(0, y, STAGE_Z);
      g.beginPath();
      g.ellipse(x, py, radius * k, radius * k * flat, 0, 0, TAU);
    };
    const [x, y, k] = this.project(0, STAGE_Y, STAGE_Z);
    const wide = STAGE_R * k;
    const tall = wide * flat;
    const under = this.project(0, 0, STAGE_Z)[1];
    this.light(x, under + 6, wide * 1.3, tall * 1.45, look.ink, 0.95);
    // Its side, then its top: the same dark stone, lit from above.
    g.fillStyle = look.ink;
    for (const step of [0, 0.05, 0.1, 0.15]) {
      ellipse(step, STAGE_R);
      g.fill();
    }
    g.fillStyle = look.plinth;
    g.globalAlpha = 0.6;
    for (const step of [0.02, 0.07, 0.12, 0.17]) {
      ellipse(step, STAGE_R);
      g.fill();
    }
    g.globalAlpha = 1;
    g.save();
    ellipse(STAGE_Y, STAGE_R);
    g.clip();
    g.fillStyle = look.plinth;
    g.fillRect(x - wide, y - tall, wide * 2, tall * 2);
    this.light(x, y - tall * 0.25, wide, tall, look.light, 0.13);
    for (const side of ['me', 'opponent'] as const) {
      const [sx, sy, sk] = this.project(
        this.at(`${side}X`, this.places[side][0]),
        STAGE_Y,
        this.at(`${side}Z`, this.places[side][1]),
      );
      const pool = 1.25 * sk;
      this.light(sx, sy, pool, pool * flat, look[side].mid, 0.5 * Math.min(1.3, this.share(side)));
    }
    g.restore();
    g.strokeStyle = this.across(x, wide);
    for (const [thick, alpha] of [
      [9, 0.1],
      [1.8, 0.9],
    ] as const) {
      g.globalAlpha = alpha;
      g.lineWidth = thick;
      ellipse(STAGE_Y, STAGE_R);
      g.stroke();
    }
    // The pick window: what is left of it, from twelve o'clock.
    const left = look.ring;
    const [rx, ry] = [wide * 0.72, tall * 0.72];
    g.lineWidth = 1.2;
    g.strokeStyle = look.light;
    g.globalAlpha = 0.16;
    g.beginPath();
    g.ellipse(x, y, rx, ry, 0, 0, TAU);
    g.stroke();
    g.globalAlpha = 1;
    if (left !== null && left > 0) {
      g.lineWidth = 3.5;
      g.lineCap = 'round';
      g.strokeStyle = look.ringColour;
      g.beginPath();
      g.ellipse(x, y, rx, ry, 0, -Math.PI / 2, -Math.PI / 2 + Math.min(1, left) * TAU);
      g.stroke();
      g.lineCap = 'butt';
    }
  }

  /** What a landing sends across the floor: a thin ring, widening as it fades. */
  private paintRipples(): void {
    const { back: g } = this;
    g.strokeStyle = this.look.light;
    for (const { x, z, t, much } of this.ripples) {
      const p = t / 1.3;
      const [px, py, k] = this.project(x, STAGE_Y, z);
      const radius = (0.4 + 3.4 * (1 - (1 - p) ** 2)) * k;
      g.globalAlpha = Math.min(0.5, 0.26 * much) * (1 - p) ** 2;
      g.lineWidth = 2.4 * (1 - p) + 0.4;
      g.beginPath();
      g.ellipse(px, py, radius, (radius * (EYE - STAGE_Y)) / z, 0, 0, TAU);
      g.stroke();
    }
    g.globalAlpha = 1;
  }

  /** The little signs, far to near; only those well in front cover a character. */
  private paintHands(): void {
    for (const hand of this.hands) {
      const g = hand.z > 3.2 ? this.back : this.front;
      const [x, y, k] = this.project(hand.x, hand.y, hand.z);
      const size = hand.size * k;
      const alpha = Math.min(1, hand.life * 2.2);
      if (hand.y < 1.6 && hand.z > 2) {
        const [fx, fy] = this.project(hand.x, 0.02, hand.z);
        g.globalAlpha = 0.3 * alpha * (1 - hand.y / 1.6);
        g.fillStyle = this.look.ink;
        g.beginPath();
        g.ellipse(fx, fy, size * 0.36, size * 0.13, 0, 0, TAU);
        g.fill();
      }
      const sprite = this.sprites[hand.sprite];
      if (sprite === undefined) continue;
      g.save();
      g.globalAlpha = alpha;
      g.translate(x, y);
      g.rotate(hand.turn * 0.5);
      g.scale(0.35 + 0.65 * Math.abs(Math.cos(hand.flip * 0.5)), 1);
      g.drawImage(sprite, -size / 2, -size / 2, size, size);
      g.restore();
      g.globalAlpha = 1;
    }
  }

  private paintBlast(): void {
    const { front: g, look } = this;
    for (const shock of this.shocks) {
      if (shock.t <= 0) continue;
      const p = 1 - (1 - shock.t / 0.55) ** 3;
      const [x, y] = this.project(0, 1.6, 4.2);
      g.strokeStyle = look.light;
      g.globalAlpha = 0.7 * (1 - p);
      g.lineWidth = 9 * shock.size * (1 - p);
      g.beginPath();
      g.arc(x, y, p * 250 * shock.size, 0, TAU);
      g.stroke();
    }
    // Soft to the edge, so many of them are one cloud.
    for (const puff of this.puffs) {
      if (puff.age < 0) continue;
      const spread = ((1 - Math.exp(-puff.age * 4)) / 4) * 3;
      const [x, y, k] = this.project(puff.x + puff.vx * spread, puff.y + puff.vy * spread, 4.1);
      const swell = Math.sin(Math.PI * clamp(puff.age / puff.life, 0, 1) ** 0.42);
      const radius = puff.size * k * swell * 1.7;
      if (radius <= 0) continue;
      const cloud = g.createRadialGradient(x, y, 0, x, y, radius);
      cloud.addColorStop(0, puff.colour);
      cloud.addColorStop(0.45, puff.shade);
      cloud.addColorStop(1, clearOf(puff.shade));
      g.globalAlpha = 0.85 * swell;
      g.fillStyle = cloud;
      g.beginPath();
      g.arc(x, y, radius, 0, TAU);
      g.fill();
    }
    g.globalAlpha = 1;
    if (this.flash > 0.02 && !this.calm) {
      g.globalAlpha = this.flash * 0.4;
      g.fillStyle = look.light;
      g.fillRect(0, 0, this.width, this.height);
      g.globalAlpha = 1;
    }
  }

  /* ------------------------------------------------------------- springs */

  private spring(name: string, target: number, hz: number, damping: number, dt: number): number {
    let channel = this.channels.get(name);
    if (channel === undefined) {
      channel = [target, 0];
      this.channels.set(name, channel);
    }
    const w = hz * TAU;
    const steps = Math.max(1, Math.ceil(dt * 90));
    for (let i = 0; i < steps; i += 1) {
      channel[1] += ((w * w * (target - channel[0]) - 2 * damping * w * channel[1]) * dt) / steps;
      channel[0] += (channel[1] * dt) / steps;
    }
    return channel[0];
  }

  private at(name: string, fallback: number): number {
    return this.channels.get(name)?.[0] ?? fallback;
  }
}

function contextOf(canvas: HTMLCanvasElement): CanvasRenderingContext2D | null {
  try {
    return canvas.getContext('2d');
  } catch {
    return null;
  }
}

/** The same colour, fully clear: a gradient to plain `transparent` goes grey on the way. */
export function clearOf(colour: string): string {
  const hex = /^#[\da-f]{6}$/iu.exec(colour);
  if (hex !== null) return `${colour}00`;
  const inside = /^([a-z]+)\((.*)\)$/iu.exec(colour);
  if (inside === null) return 'transparent';
  const [, name = '', body = ''] = inside;
  const [channels = ''] = body.split('/');
  return channels.includes(',')
    ? `rgba(${channels.split(',').slice(0, 3).join(',')}, 0)`
    : `${name}(${channels.trim()} / 0)`;
}

const SPRITE_PX = 96;

/** Each sign in each colour, drawn once: a tiny glove. */
function signSprites(look: HallLook): HTMLCanvasElement[] {
  const colours = [
    [look.me.mid, look.me.high],
    [look.opponent.mid, look.opponent.high],
    [look.light, look.light],
    [look.me.high, look.light],
    [look.opponent.high, look.light],
  ] as const;
  return RPS_HANDS.flatMap((kind) =>
    colours.flatMap(([body, shine]) => {
      const canvas = document.createElement('canvas');
      canvas.width = SPRITE_PX;
      canvas.height = SPRITE_PX;
      const g = contextOf(canvas);
      if (g === null) return [];
      g.translate(48, 56);
      g.lineCap = 'round';
      const fingers = (colour: string, width: number, nudge: number): void => {
        g.strokeStyle = colour;
        g.lineWidth = width;
        [-16, -5.5, 5.5, 16].forEach((x, i) => {
          const [extension, angle] = RPS_HAND_POSE[kind].fingers[i] ?? [0, 0];
          const length = extension > 0.5 ? 34 : 12;
          const turn = (angle * 1.2 * Math.PI) / 180;
          g.beginPath();
          g.moveTo(x, -6);
          g.lineTo(x + Math.sin(turn) * length + nudge, -6 - Math.cos(turn) * length + nudge);
          g.stroke();
        });
        if (kind === 'paper') {
          g.beginPath();
          g.moveTo(-16, 8);
          g.lineTo(-33 + nudge, -3 + nudge);
          g.stroke();
        }
      };
      fingers(body, 10, 0);
      g.fillStyle = body;
      g.beginPath();
      g.roundRect(-23, -12, 46, 40, 15);
      g.fill();
      g.globalAlpha = 0.75;
      fingers(shine, 2.6, -1.5);
      return [canvas];
    }),
  );
}
