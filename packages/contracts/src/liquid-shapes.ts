/**
 * Water, as outlines (TASK-306, TASK-307): the shapes the product pictures on
 * the sign-up and sign-in screens are cut to, and where those pictures go. The
 * web and the phone app both draw from here, so the phone's engine has to run
 * it: Hermes has no `toSorted` or `toReversed`.
 *
 * Pure functions of their inputs, so a test can sweep them: a shape is a closed
 * SVG path in a 200 × 200 box at one instant `t` (seconds), and drawing it at
 * successive instants is what makes the water move. Each kind is a different
 * form water takes, not one blob with different numbers.
 */

export const LIQUID_KINDS = ['drop', 'puddle', 'splash', 'ripple', 'wave', 'merge'] as const;
export type LiquidKind = (typeof LIQUID_KINDS)[number];

/** How the pictures are shown: how many at a time, and for how long (q1509). */
export const LIQUID_SHOW = {
  count: 3,
  /** How long a set is fully shown, and how long it takes to arrive and to leave. */
  holdMs: 3_000,
  fadeMs: 600,
  /** Each picture starts this long after the one before it. */
  staggerMs: 140,
  /** Fewer than two sets would only repeat, so none are shown. */
  fewest: 6,
} as const;

/** The box every path is drawn in. */
export const LIQUID_BOX = 200;

const CENTRE = LIQUID_BOX / 2;
const TAU = Math.PI * 2;
/** Points stay this close to the centre, so no outline is cut by the box. */
const REACH = CENTRE - 2;

type Point = readonly [x: number, y: number];

/** A ring of points around the centre from a radius at each angle. */
function polar(count: number, radius: (angle: number) => number, turn = 0): Point[] {
  return Array.from({ length: count }, (_, index) => {
    const angle = (index / count) * TAU;
    const r = Math.min(REACH, radius(angle));
    return [CENTRE + r * Math.cos(angle + turn), CENTRE + r * Math.sin(angle + turn)] as const;
  });
}

const n = (value: number): string => value.toFixed(1);

/** A smooth closed curve through the points (Catmull–Rom, as cubic Béziers). */
function closed(points: readonly Point[]): string {
  const at = (index: number): Point => points[(index + points.length) % points.length] as Point;
  const [startX, startY] = at(0);
  let path = `M${n(startX)} ${n(startY)}`;
  for (let index = 0; index < points.length; index += 1) {
    const [p0, p1, p2, p3] = [at(index - 1), at(index), at(index + 1), at(index + 2)];
    path +=
      `C${n(p1[0] + (p2[0] - p0[0]) / 6)} ${n(p1[1] + (p2[1] - p0[1]) / 6)} ` +
      `${n(p2[0] - (p3[0] - p1[0]) / 6)} ${n(p2[1] - (p3[1] - p1[1]) / 6)} ` +
      `${n(p2[0])} ${n(p2[1])}`;
  }
  return `${path}Z`;
}

function bead(x: number, y: number, r: number): string {
  return closed(
    Array.from({ length: 8 }, (_, index) => {
      const angle = (index / 8) * TAU;
      return [x + r * Math.cos(angle), y + r * Math.sin(angle)] as const;
    }),
  );
}

/**
 * The outline of `kind` at `t` seconds. `seed` (0–1) sets its proportions and
 * lean, so two drops are not the same drop. Drawn with the even-odd rule: the
 * ripple's rings are holes between its loops.
 */
export function liquidPath(kind: LiquidKind, seed: number, t: number): string {
  const lean = seed * TAU;

  switch (kind) {
    /* A falling drop: a point above, a full belly that sways, a bead behind it. */
    case 'drop': {
      const tilt = (seed - 0.5) * 0.5;
      const [sin, cos] = [Math.sin(tilt), Math.cos(tilt)];
      const body = Array.from({ length: 32 }, (_, index): Point => {
        const angle = (index / 32) * TAU;
        const belly = (1 - Math.cos(angle)) / 2;
        const x = 66 * Math.sin(angle) * Math.sin(angle / 2) ** 1.3 + 4 * belly * Math.sin(t * 1.7);
        const y = -76 * Math.cos(angle) + 3 * belly * Math.sin(t * 2.3 + lean);
        return [CENTRE + x * cos - y * sin, CENTRE + 8 + x * sin + y * cos];
      });
      const beadX = seed < 0.5 ? 158 : 42;
      return closed(body) + bead(beadX, 42 + 4 * Math.sin(t * 1.9), 11);
    }

    /* Still water on a table: wide, low, slow at the edges. */
    case 'puddle':
      return closed(
        polar(
          28,
          (angle) =>
            76 *
            (1 +
              0.15 * Math.cos(2 * angle) +
              0.09 * Math.sin(3 * angle + lean + t * 0.9) +
              0.06 * Math.sin(5 * angle - t * 1.3)),
          (seed - 0.5) * 0.8,
        ),
      );

    /* A crown thrown outwards: rounded arms, each with its own droplet. */
    case 'splash': {
      const arms = 5 + Math.floor(seed * 3);
      // Uneven on purpose, in direction, length and width: even arms draw a star.
      const thrown = Array.from({ length: arms }, (_, arm) => ({
        angle: (arm / arms) * TAU + 0.3 * Math.sin(arm * 5.1 + lean),
        reach: 21 + 11 * Math.sin(arm * 2.4 + lean) + 3 * Math.sin(arm + t * 1.6),
        width: 0.05 + 0.03 * Math.sin(arm * 3.7 + lean),
      }));
      const body = polar(
        72,
        (angle) => {
          let r = 48 + 3 * Math.sin(2 * angle + t) + 2 * Math.sin(3 * angle - t);
          for (const arm of thrown) {
            const off = Math.atan2(Math.sin(angle - arm.angle), Math.cos(angle - arm.angle));
            r += arm.reach * Math.exp(-(off * off) / arm.width);
          }
          return Math.min(r, 80);
        },
        lean,
      );
      const beads = thrown.map(({ angle }, arm) => {
        const r = 91 + 1.5 * Math.sin(t * 1.4 + arm);
        const [x, y] = [Math.cos(angle + lean), Math.sin(angle + lean)];
        return arm % 3 === 1 ? '' : bead(CENTRE + r * x, CENTRE + r * y, 3 + (arm % 2) * 3);
      });
      return closed(body) + beads.join('');
    }

    /* A drop just landed: a disc and the rings running out from it. */
    case 'ripple': {
      const ring = (radius: number, phase: number): string =>
        closed(
          polar(
            28,
            (angle) =>
              radius +
              1.6 * Math.sin(4 * angle + t * 1.8 + phase) +
              1.4 * Math.sin(t * 2.2 - phase),
          ),
        );
      return [44, 54, 71, 80, 92].map((radius, index) => ring(radius, lean + index)).join('');
    }

    /* A length of running water, rounded where it ends. */
    case 'wave': {
      const line = (u: number): number =>
        CENTRE + (14 + 8 * seed) * Math.sin(u * 3.6 + lean + t * 1.5);
      const half = (u: number): number =>
        (44 + 5 * Math.sin(u * 5 - t * 1.2)) * Math.sqrt(Math.max(0, 1 - Math.abs(u) ** 4));
      const across = Array.from({ length: 19 }, (_, index) => -1 + (index / 18) * 2);
      const top = across.map((u): Point => [CENTRE + 94 * u, line(u) - half(u)]);
      const back = Array.from({ length: 17 }, (_, index) => 1 - ((index + 1) / 18) * 2);
      const bottom = back.map((u): Point => [CENTRE + 94 * u, line(u) + half(u)]);
      return closed([...top, ...bottom]);
    }

    /* Two drops running into one: a Cassini oval, its waist filling and thinning. */
    case 'merge': {
      const a = 62;
      const b = 66.5 + 2.5 * Math.sin(t * 1.1 + lean);
      return closed(
        polar(
          48,
          (angle) =>
            Math.sqrt(
              a * a * Math.cos(2 * angle) + Math.sqrt(b ** 4 - (a * a * Math.sin(2 * angle)) ** 2),
            ),
          lean / 2,
        ),
      );
    }
  }
}

/* ---------------------------------------------------------------- placement */

export interface PictureBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface PicturePlacement {
  readonly x: number;
  readonly y: number;
  readonly size: number;
}

/** Clear space kept around the form and between pictures, in pixels. */
const GAP = 10;
const TRIES = 80;

function apart(one: PictureBox, other: PictureBox): boolean {
  return (
    one.x + one.width + GAP <= other.x ||
    other.x + other.width + GAP <= one.x ||
    one.y + one.height + GAP <= other.y ||
    other.y + other.height + GAP <= one.y
  );
}

/**
 * Random spots for up to `count` pictures, each a different size, inside `area`
 * and clear of `obstacles` (the logo and the form) and of each other. A size
 * that finds no room is tried smaller; a picture that still finds none is left
 * out, because nothing may sit behind the words of the form.
 */
export function placePictures({
  area,
  obstacles,
  count,
  random,
}: {
  readonly area: { readonly width: number; readonly height: number };
  readonly obstacles: readonly PictureBox[];
  readonly count: number;
  readonly random: () => number;
}): readonly PicturePlacement[] {
  // Small where the page is narrow, or the area is only a band of it (the phone app).
  const small = area.width < 1024 || area.height < 320;
  const [smallest, largest] = small ? [68, 104] : [130, 320];
  const taken: PictureBox[] = [...obstacles];
  const placed: PicturePlacement[] = [];

  // Largest first: the hard one to seat gets the emptiest page.
  for (let index = 0; index < count; index += 1) {
    const band = (count - 1 - index + 0.35 + random() * 0.65) / count;
    let size = smallest + (largest - smallest) * band;

    for (let attempt = 1; attempt <= TRIES; attempt += 1) {
      const box = {
        x: random() * (area.width - size),
        y: random() * (area.height - size),
        width: size,
        height: size,
      };
      const inside = box.x >= 0 && box.y >= 0;
      if (inside && taken.every((other) => apart(box, other))) {
        taken.push(box);
        placed.push({ x: Math.round(box.x), y: Math.round(box.y), size: Math.round(size) });
        break;
      }
      if (attempt % 16 === 0) size = Math.max(smallest * 0.8, size * 0.85);
    }
  }
  return placed;
}

/** `count` of `items` in random order, avoiding `last` when there are enough others. */
export function pickFresh<T>(
  items: readonly T[],
  last: readonly T[],
  count: number,
  random: () => number,
): readonly T[] {
  const others = items.filter((item) => !last.includes(item));
  const pool = [...(others.length >= count ? others : items)];
  const picked: T[] = [];
  while (picked.length < count && pool.length > 0) {
    picked.push(...pool.splice(Math.floor(random() * pool.length), 1));
  }
  return picked;
}
