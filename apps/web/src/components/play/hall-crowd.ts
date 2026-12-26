/**
 * The house: bleachers in a bowl round the stage, and the people in them
 * (PRD §12 q1504).
 *
 * They sit, sway and clap between rounds, now and then send a wave round, get to
 * their feet as the signs are called, jump at every blow, and when somebody has
 * won that side keeps jumping while the other sits down. All of it is decoration
 * over what the arena has already shown: the crowd is told how loud to be, and
 * who won only once the arena has said so.
 *
 * Each person is one of a few small drawings made once — a look, an outfit, a
 * pose — so a full house is a few hundred `drawImage` calls and no paths.
 */

import type { HallLook } from '@/components/play/hall';

type Point = readonly [x: number, y: number, scale: number];

/** The room as the crowd needs it: a canvas, its camera, and its size in units. */
export interface Room {
  readonly g: CanvasRenderingContext2D;
  readonly project: (x: number, y: number, z: number) => Point;
  readonly width: number;
  readonly height: number;
  /** Who the house is with, -1..1: 1 is this viewer's side, 0 before anybody has won. */
  readonly won: number;
}

interface Person {
  readonly angle: number;
  readonly x: number;
  readonly z: number;
  /** How easily they get up, and where in the beat they are. */
  readonly shy: number;
  readonly phase: number;
  readonly drawings: readonly HTMLCanvasElement[];
  readonly size: number;
  /** Arms: 0 in the lap, 1 straight up. */
  arms: number;
  /** A camera going off, 1 fading to 0. */
  camera: number;
}

interface Row {
  readonly tier: number;
  readonly radius: number;
  readonly people: readonly Person[];
}

const TAU = Math.PI * 2;
/** The bowl is centred on the stage. */
const CENTRE_Z = 4.6;
/** The barrier round the floor, and the rows behind it. */
const FLOOR_R = 6.3;
const BARRIER_Y = 0.95;
const TIERS = 12;
const AISLES = [-0.92, -0.33, 0.33, 0.92] as const;
const radiusOf = (tier: number): number => 6.9 + tier * 0.82;
const heightOf = (tier: number): number => 0.75 + tier * 0.86;
/** One person's width along the bench, and how tall their drawing stands. */
const SEAT_W = 0.7;
const PERSON_H = 1.86;
/** The drawings: arms at six heights, then hands apart and together. */
const ARMS = [0, 0.2, 0.4, 0.6, 0.8, 1] as const;
const APART = 6;
const TOGETHER = 7;
const DRAWN = { width: 72, height: 96, density: 1.5 } as const;
const LOOKS = 4;

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const mix = (a: number, b: number, t: number): number => a + (b - a) * t;
/** A number that is different for every `n` and the same every time. */
const scatter = (n: number): number => {
  const s = Math.sin(n * 127.1) * 43_758.5453;
  return s - Math.floor(s);
};

export class Crowd {
  private rows: Row[] = [];
  /** How far the bowl is pulled out sideways to fill a wide arena. */
  private stretch = 0;
  private folk: HTMLCanvasElement[][][] = [];
  private clock = 0;
  private loud = 0.2;
  private wanted = 0.2;

  /** `calm`: reduced motion, one still picture of a house that is enjoying itself. */
  constructor(
    private look: HallLook,
    private readonly calm: boolean,
  ) {
    this.folk = drawFolk(look);
    if (calm) this.clock = 3;
  }

  setLook(look: HallLook, recoloured: boolean): void {
    this.look = look;
    if (!recoloured) return;
    this.folk = drawFolk(look);
    this.seat();
  }

  /** Fill an arena `wide` times as wide as a phone's. */
  resize(wide: number): void {
    const stretch = Math.round(clamp(wide, 1, 3.2) * 10) / 10;
    if (stretch === this.stretch) return;
    this.stretch = stretch;
    this.seat();
  }

  /** How loud the house is from now on, 0..1. */
  cheer(loud: number): void {
    this.wanted = loud;
  }

  /** Something landed: up at once, and back down over a second. */
  gasp(much: number): void {
    this.loud = Math.min(1, this.loud + much);
  }

  step(dt: number): void {
    if (this.calm) return;
    this.clock += dt;
    const quick = this.wanted > this.loud ? 9 : 1.6;
    this.loud += (this.wanted - this.loud) * (1 - Math.exp(-dt * quick));
    for (const { people } of this.rows) {
      for (const person of people) {
        if (person.camera > 0) person.camera = Math.max(0, person.camera - dt * 4);
        else if (this.loud > 0.35 && Math.random() < this.loud * dt * 0.05) person.camera = 1;
      }
    }
  }

  /** How loud it is right now: the beams swing with it. */
  get noise(): number {
    return this.loud;
  }

  /** The bleachers and everybody on them, far to near. */
  paint(room: Room): void {
    const { g, project } = room;
    const { house, ink, light } = this.look;
    for (const { tier, radius, people } of this.rows) {
      const y = heightOf(tier);
      const step = tier % 2 === 0 ? house.low : house.step;
      this.band(room, radius + 0.8, y, y + 0.86, step, house.edge, 0.35);
      for (const person of people) this.person(room, person, y);
      // The bench in front of their knees, and the steps down between the blocks.
      this.band(room, radius, y - 0.5, y + 0.2, step, house.rail, 0.3);
      for (const aisle of AISLES) {
        const half = 0.34 / radius / this.stretch;
        const [top, foot] = this.arc(
          project,
          radius - 0.01,
          y - 0.5,
          y + 0.2,
          aisle - half,
          aisle + half,
          2,
        );
        fill(g, [...top, ...foot.toReversed()], house.aisle);
        trace(g, top, house.rail, 1.4, 0.55);
      }
      // The further back, the deeper in the dark: each row dims all those behind it.
      g.globalAlpha = tier > 3 ? 0.085 : 0.045;
      g.fillStyle = ink;
      g.fillRect(-30, -30, room.width + 60, room.height + 60);
      g.globalAlpha = 1;
    }
    for (const { tier, people } of this.rows) {
      for (const { x, z, camera } of people) {
        if (camera <= 0) continue;
        const [px, py, k] = project(x, heightOf(tier) + 0.95, z);
        g.globalAlpha = 0.85 * camera;
        star(g, px, py, k * 0.34 * Math.sin(Math.PI * camera), light);
      }
    }
    g.globalAlpha = 1;
  }

  /** The floor's edge, for whoever paints the floor. */
  floor(room: Room): readonly Point[] {
    return this.arc(room.project, FLOOR_R, 0, 0, -1.5, 1.5, 28)[0];
  }

  /** The wall round the floor, with a strip of light along its top. */
  barrier(room: Room, strip: CanvasGradient): void {
    const { g, project } = room;
    const [top, foot] = this.arc(project, FLOOR_R, 0, BARRIER_Y, -1.5, 1.5, 36);
    fill(g, [...top, ...foot.toReversed()], this.look.house.low);
    trace(g, top, strip, 8, 0.12);
    trace(g, top, strip, 2, 0.9);
  }

  /* ------------------------------------------------------------------ */

  private person(room: Room, person: Person, y: number): void {
    const { g, project, width, won } = room;
    const t = this.clock;
    const [px, , k] = project(person.x, y, person.z);
    if (px < -40 || px > width + 40) return;
    const theirs = person.angle < 0 === won > 0;
    const heart = Math.abs(won) > 0.15 ? (theirs ? 1 : 0.3) : 1;
    // When nothing much is on, a wave goes round.
    const wave = this.loud > 0.3 ? 9 : person.angle - (((t * 0.16) % 1.6) * 2.6 - 2);
    const loud = Math.max(this.loud * heart, Math.exp(-((wave / 0.2) ** 2)));
    const beat = Math.sin(t * (6.2 + person.shy * 3) + person.phase);
    const up = loud > 0.3 + person.shy * 0.62;
    const goal = up ? 0.72 + 0.28 * beat : 0;
    person.arms += (goal - person.arms) * (this.calm ? 1 : 0.16);
    const jump = up ? 0.17 * Math.max(0, beat) * loud : 0.02 * Math.sin(t * 1.7 + person.phase);
    const clapping = person.arms < 0.16 && person.shy < 0.35 + loud * 0.5;
    const pose = clapping
      ? Math.sin(t * (9 + person.shy * 4) + person.phase) > 0
        ? APART
        : TOGETHER
      : Math.round(clamp(person.arms, 0, 1) * (ARMS.length - 1));
    const drawing = person.drawings[pose];
    if (drawing === undefined) return;
    const tall = PERSON_H * k * person.size;
    const wide = (tall * DRAWN.width) / DRAWN.height;
    const sway = Math.sin(t * 1.3 + person.phase) * 0.03 * k;
    const foot = project(person.x, y + jump - 0.42, person.z)[1];
    g.drawImage(drawing, px - wide / 2 + sway, foot - tall, wide, tall);
  }

  /** Put somebody on every seat but a few, and nobody on the steps. */
  private seat(): void {
    this.rows = [];
    if (this.stretch === 0) return;
    for (let tier = TIERS - 1; tier >= 0; tier -= 1) {
      const radius = radiusOf(tier);
      const along = SEAT_W / radius / this.stretch;
      const people: Person[] = [];
      for (let n = 0; n * along < 2.5; n += 1) {
        const id = tier * 97.3 + n * 3.71;
        const angle = n * along - 1.25 + (scatter(id) - 0.5) * along * 0.3;
        const onSteps = AISLES.some((aisle) => Math.abs(angle - aisle) < along * 0.9);
        if (onSteps || scatter(id + 1) < 0.05) continue;
        // One in three has come for a corner, and dresses for it.
        const fan = scatter(id + 2) < 0.3;
        const outfit = fan ? (angle < 0 ? 3 : 4) : Math.floor(scatter(id + 6) * 3);
        people.push({
          angle,
          x: (radius + 0.3) * Math.sin(angle) * this.stretch,
          z: CENTRE_Z + (radius + 0.3) * Math.cos(angle),
          shy: scatter(id + 3),
          phase: scatter(id + 4) * TAU,
          drawings: this.folk[outfit]?.[Math.floor(scatter(id + 5) * LOOKS)] ?? [],
          size: 0.92 + scatter(id + 7) * 0.18,
          arms: 0,
          camera: 0,
        });
      }
      this.rows.push({ tier, radius, people });
    }
  }

  /** The top and the foot of a curved wall. */
  private arc(
    project: Room['project'],
    radius: number,
    low: number,
    high: number,
    from: number,
    to: number,
    pieces: number,
  ): readonly [top: Point[], foot: Point[]] {
    const top: Point[] = [];
    const foot: Point[] = [];
    for (let i = 0; i <= pieces; i += 1) {
      const angle = mix(from, to, i / pieces);
      const x = radius * Math.sin(angle) * Math.max(1, this.stretch);
      const z = Math.max(1.4, CENTRE_Z + radius * Math.cos(angle));
      top.push(project(x, high, z));
      foot.push(project(x, low, z));
    }
    return [top, foot];
  }

  private band(
    room: Room,
    radius: number,
    low: number,
    high: number,
    colour: string,
    edge: string,
    alpha: number,
  ): void {
    const [top, foot] = this.arc(room.project, radius, low, high, -1.4, 1.4, 28);
    fill(room.g, [...top, ...foot.toReversed()], colour);
    trace(room.g, top, edge, 1.2, alpha);
  }
}

function path(g: CanvasRenderingContext2D, points: readonly Point[]): void {
  g.beginPath();
  for (const [x, y] of points) g.lineTo(x, y);
}

function fill(g: CanvasRenderingContext2D, points: readonly Point[], colour: string): void {
  path(g, points);
  g.closePath();
  g.fillStyle = colour;
  g.fill();
}

function trace(
  g: CanvasRenderingContext2D,
  points: readonly Point[],
  colour: string | CanvasGradient,
  thick: number,
  alpha: number,
): void {
  path(g, points);
  g.strokeStyle = colour;
  g.lineWidth = thick;
  g.globalAlpha = alpha;
  g.stroke();
  g.globalAlpha = 1;
}

/** A four-pointed glint. */
function star(g: CanvasRenderingContext2D, x: number, y: number, r: number, colour: string): void {
  g.beginPath();
  for (let i = 0; i < 8; i += 1) {
    const reach = i % 2 === 0 ? r : r * 0.22;
    g.lineTo(x + Math.cos((i * TAU) / 8) * reach, y + Math.sin((i * TAU) / 8) * reach);
  }
  g.closePath();
  g.fillStyle = colour;
  g.fill();
}

/** Every outfit, in every look, in every pose. */
function drawFolk(look: HallLook): HTMLCanvasElement[][][] {
  const { house, me, opponent } = look;
  const outfits = [...house.wear, [me.deep, me.low], [opponent.deep, opponent.low]] as const;
  return outfits.map(([wear, trim], outfit) =>
    Array.from({ length: LOOKS }, (_, kind) => {
      const skin = house.skin[(kind * 3 + outfit) % house.skin.length] ?? trim;
      const hair = house.hair[(kind + outfit) % house.hair.length] ?? look.ink;
      return [...ARMS, 'apart' as const, 'together' as const].flatMap((pose) => {
        const canvas = document.createElement('canvas');
        canvas.width = DRAWN.width * DRAWN.density;
        canvas.height = DRAWN.height * DRAWN.density;
        const g = canvas.getContext('2d');
        if (g === null) return [];
        g.scale(DRAWN.density, DRAWN.density);
        drawPerson(g, { wear, trim, skin, hair, ink: look.ink, kind, pose });
        return [canvas];
      });
    }),
  );
}

interface Drawing {
  readonly wear: string;
  readonly trim: string;
  readonly skin: string;
  readonly hair: string;
  readonly ink: string;
  /** 0 a bun, 1 long hair, 2 short hair and one fist, 3 a cap. */
  readonly kind: number;
  readonly pose: number | 'apart' | 'together';
}

function drawPerson(g: CanvasRenderingContext2D, of: Drawing): void {
  const { wear, trim, skin, hair, ink, kind, pose } = of;
  g.lineCap = 'round';
  g.lineJoin = 'round';
  const raised = typeof pose === 'number' ? pose : 0.3;
  const hands = pose === 'apart' ? 6 : pose === 'together' ? -1 : 3;
  const dot = (x: number, y: number, rx: number, ry = rx): void => {
    g.beginPath();
    g.ellipse(x, y, rx, ry, 0, 0, TAU);
    g.fill();
  };
  if (kind === 1) {
    g.fillStyle = hair;
    g.beginPath();
    g.roundRect(24.5, 28, 23, 30, 11);
    g.fill();
  }
  g.fillStyle = wear;
  g.beginPath();
  g.roundRect(20, 51, 32, 50, 13);
  g.fill();
  g.strokeStyle = trim;
  g.lineWidth = 2;
  g.beginPath();
  g.moveTo(24, 56);
  g.quadraticCurveTo(36, 49, 48, 56);
  g.stroke();

  g.fillStyle = skin;
  g.fillRect(32, 44, 8, 9);
  dot(36, 37, 10, 11.5);
  g.fillStyle = kind === 3 ? trim : hair;
  g.beginPath();
  g.ellipse(36, 33, 11, 9.5, 0, Math.PI, TAU);
  g.fill();
  if (kind === 0) dot(36, 22, 4.6);
  if (kind === 3) g.fillRect(24, 31, 24, 3);
  g.fillStyle = ink;
  dot(32, 38, 1.3);
  dot(40, 38, 1.3);
  if (raised > 0.35) dot(36, 43.2, 3, 2.9);
  else {
    g.strokeStyle = ink;
    g.lineWidth = 1.3;
    g.beginPath();
    g.arc(36, 41, 3, 0.4, 2.74);
    g.stroke();
  }

  for (const side of [-1, 1] as const) {
    const lifted = kind === 2 && side === -1 ? 0 : raised;
    const elbow = [36 + side * mix(19, 20, lifted), mix(74, 46, lifted)] as const;
    const hand = [36 + side * mix(hands, 15, lifted), mix(70, 20, lifted)] as const;
    g.strokeStyle = wear;
    g.lineWidth = 8.5;
    g.beginPath();
    g.moveTo(36 + side * 13, 58);
    g.lineTo(...elbow);
    g.stroke();
    g.strokeStyle = skin;
    g.lineWidth = 6;
    g.beginPath();
    g.moveTo(...elbow);
    g.lineTo(...hand);
    g.stroke();
    g.fillStyle = skin;
    dot(hand[0], hand[1], 4.2);
  }
}
