/**
 * The face-off's motion (PRD §12 q1345): springs, not keyframes.
 *
 * The owner called the CSS pump "mechanical": every state change restarted a
 * keyframe from frame 0, every beat was the same, and the body moved as one
 * block. Here every moving value is a damped spring that leaves from where it
 * is, so nothing snaps:
 *
 * - **The swing.** On a decided cycle both fists swing in toward each other
 *   three times, 45°, 55° and 65°, rooted at the base (the wrapper's
 *   `transform-origin` is its bottom edge). A shear channel trails the swing's
 *   speed, so the top of the body bends behind and wobbles straight: elastic,
 *   base planted. Then the hold, the throw with a smear stretch, and the signs.
 * - **The ring.** Six glossy coins of the three signs orbit over the seats,
 *   stepping round like a carousel. They appear only once this viewer has
 *   committed (the Commit press), spin the matching sign to the front on each
 *   beat (always rock, paper, scissors: they never hint at a pick), and
 *   whirl away before the throw.
 * - **The keys.** From the commit until the winner is declared, the three
 *   pick tiles light in their own colours one after another, like a piano.
 *   Round-robin, so one key lights at most about three times a second
 *   (WCAG 2.3.1).
 * - **The rain.** When a seat wins a cycle, tiny coins of its sign fall over
 *   the arena, each looping in its own small circle.
 *
 * Imperative on purpose: sixty writes a second to a handful of `transform`s
 * through React state would re-render the arena every frame. The component
 * owns the DOM; this only writes `style`. Never created under reduced motion.
 */

import { RPS_HANDS, type RpsHandKind } from '@jeiger/contracts';

/** The three beats, each a touch quicker than the last. */
export const BEATS_MS = [620, 540, 470] as const;
const SWING_DEG = [45, 55, 65] as const;
/** Drawn back before the throw: the moment of tension. */
const HOLD_MS = 340;
/** The throw's smear: the signs swap in at its fastest frame. */
const SMEAR_MS = 70;
/** From a decided cycle to the two signs on screen. */
export const SWING_MS = BEATS_MS.reduce((sum, beat) => sum + beat, 0) + HOLD_MS + SMEAR_MS;
/** When the throw starts, inside {@link SWING_MS}. */
const THROW_AT_MS = SWING_MS - SMEAR_MS;

const RING_COINS = 6;
const SLOT = (Math.PI * 2) / RING_COINS;
/** The ring coin's drawn size in px, before the arena's own scale. */
export const COIN_PX = 112;
/** How much bigger the coin at the front of the ring grows (half again). */
const FRONT_GROW = 0.5;
const RAIN_DROPS = 46;
const MIN_KEY_GAP_MS = 115;

interface Spring {
  v: number;
  t: number;
  vel: number;
  k: number;
  c: number;
}

const spring = (v: number, k = 260, c = 20): Spring => ({ v, t: v, vel: 0, k, c });

function step(s: Spring, h: number): void {
  const a = -s.k * (s.v - s.t) - s.c * s.vel;
  s.vel += a * h;
  s.v += s.vel * h;
}

function aim(s: Spring, t: number, k: number, c: number): void {
  s.t = t;
  s.k = k;
  s.c = c;
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const rand = (lo: number, hi: number): number => lo + Math.random() * (hi - lo);

/** A seat's body: rooted at its base, so `rot` is a lean and `kx` a bend. */
class Body {
  readonly rot = spring(0);
  readonly sx = spring(1);
  readonly sy = spring(1);
  readonly y = spring(0);
  readonly kx = spring(0, 300, 15);

  constructor(
    readonly el: HTMLElement,
    /** +1 leans right (the viewer's seat, on the left); -1 leans left. */
    readonly side: 1 | -1,
  ) {}

  to(target: { rot?: number; sx?: number; sy?: number; y?: number }, k: number, c: number): void {
    if (target.rot !== undefined) aim(this.rot, target.rot, k, c);
    if (target.sx !== undefined) aim(this.sx, target.sx, k, c);
    if (target.sy !== undefined) aim(this.sy, target.sy, k, c);
    if (target.y !== undefined) aim(this.y, target.y, k, c);
  }

  frame(h: number): void {
    // The bend trails the swing's speed, then springs back straight.
    this.kx.t = clamp(this.rot.vel * 0.035, -22, 22);
    for (const s of [this.rot, this.sx, this.sy, this.y, this.kx]) step(s, h);
    const { side } = this;
    this.el.style.transform =
      `translateY(${this.y.v.toFixed(2)}px) rotate(${(side * this.rot.v).toFixed(2)}deg) ` +
      `skewX(${(side * this.kx.v).toFixed(2)}deg) scale(${this.sx.v.toFixed(4)}, ${this.sy.v.toFixed(4)})`;
  }
}

interface Coin {
  readonly el: HTMLElement;
  readonly kind: RpsHandKind;
  readonly pop: Spring;
  readonly wobble: number;
}

interface Drop {
  readonly el: HTMLElement;
  readonly x: number;
  y: number;
  vy: number;
  readonly r: number;
  readonly w: number;
  readonly phase: number;
  readonly spin: number;
  age: number;
}

export interface FaceOffMotionParts {
  /** Where the pick keys are looked up: the arena, so the panel's tiles are found too. */
  readonly keysRoot: HTMLElement;
  readonly me: HTMLElement;
  readonly opponent: HTMLElement;
  readonly ring: HTMLElement;
  readonly rain: HTMLElement;
  /** One hidden coin per sign, cloned for each drop of rain. */
  readonly drops: Readonly<Record<RpsHandKind, HTMLElement>>;
}

export type Side = 'me' | 'opponent';

export class FaceOffMotion {
  private readonly bodies: Record<Side, Body>;
  private readonly coins: Coin[];
  private readonly base = spring(Math.PI / 2, 110, 13);
  private readonly show = spring(0, 140, 18);
  private ringAuto = false;
  private ringGap = 520;
  private ringNext = 0;
  private readonly drops: Drop[] = [];
  private armed = false;
  private keysOn = false;
  private keyGap = 170;
  private keyIndex = 0;
  private readonly keyLast = new Map<RpsHandKind, number>();
  private keyTimer: ReturnType<typeof setTimeout> | undefined;
  private timers: ReturnType<typeof setTimeout>[] = [];
  private frameId = 0;
  private last = 0;
  private disposed = false;
  /** The site's sticky header, which the ring keeps clear of. */
  private readonly header: HTMLElement | null =
    typeof document === 'undefined'
      ? null
      : document.querySelector<HTMLElement>('[data-slot="app-header"]');
  /** How far the ring has moved down to clear the header (eased). */
  private drop = 0;

  constructor(private readonly parts: FaceOffMotionParts) {
    this.bodies = { me: new Body(parts.me, 1), opponent: new Body(parts.opponent, -1) };
    this.coins = [...parts.ring.querySelectorAll<HTMLElement>('[data-ring-coin]')].map((el, i) => ({
      el,
      kind: RPS_HANDS[i % 3] ?? 'rock',
      pop: spring(1, 420, 16),
      wobble: rand(0, 10),
    }));
    if (typeof requestAnimationFrame === 'function') {
      this.frameId = requestAnimationFrame(this.frame);
    }
  }

  /** The viewer has committed (or a cycle is being swung): the ring and the keys play. */
  setArmed(armed: boolean): void {
    if (armed === this.armed) return;
    this.armed = armed;
    if (armed) {
      this.show.t = 1;
      this.ringAuto = true;
      this.ringGap = 520;
      this.ringNext = 0;
      this.startKeys();
    } else {
      this.show.t = 0;
      this.ringAuto = false;
      this.stopKeys();
    }
  }

  /** A cycle was decided: three swings, the hold, then the throw. */
  swing(): void {
    this.clearTimers();
    this.setArmed(true);
    this.ringAuto = false;
    const { me, opponent } = this.bodies;
    let at = 0;
    BEATS_MS.forEach((beat, i) => {
      const deg = SWING_DEG[i] ?? 45;
      this.after(at, () => {
        this.keyGap = 150 - i * 15;
        const coin = this.bringToFront(RPS_HANDS[i] ?? 'rock');
        this.base.k = 170 + i * 50;
        this.after(beat * 0.64, () => {
          coin.pop.vel += 9 * (1 + i * 0.25);
          this.strike(coin.kind, true);
        });
      });
      for (const [body, delay] of [
        [me, 0],
        [opponent, 18],
      ] as const) {
        this.after(at + delay, () => body.to({ rot: -6, sy: 0.93, sx: 1.05 }, 520, 26));
        // Damped to about 0.62, so it peaks at `deg`, not past it.
        const k = 300 + i * 90;
        this.after(at + delay + beat * 0.22, () =>
          body.to({ rot: deg / 1.08, sy: 1.07, sx: 0.95 }, k, 1.24 * Math.sqrt(k)),
        );
        this.after(at + delay + beat * 0.64, () =>
          body.to({ rot: deg * 0.92, sy: 0.9, sx: 1.08 }, 900, 30),
        );
        this.after(at + delay + beat * 0.76, () =>
          body.to({ rot: 4, sy: 1, sx: 1 }, 260 + i * 60, 14),
        );
      }
      at += beat;
    });
    this.after(at, () => {
      for (const body of [me, opponent]) body.to({ rot: -12, sy: 0.9, sx: 1.06 }, 420, 22);
      // The ring whirls and gathers in, out of the throw's way.
      this.base.k = 60;
      this.base.t += Math.PI * 2;
      this.show.t = 0;
    });
    this.after(THROW_AT_MS, () => {
      for (const body of [me, opponent]) body.to({ rot: 58, sy: 1.3, sx: 0.82 }, 2400, 66);
    });
  }

  /** The signs are on screen: settle, stop the keys, rain the winner's sign. */
  land(winner: Side | null, winnerKind: RpsHandKind | null): void {
    this.clearTimers();
    this.armed = false;
    this.show.t = 0;
    this.ringAuto = false;
    this.base.k = 110;
    this.stopKeys();
    for (const body of Object.values(this.bodies)) {
      body.to({ rot: 0, sy: 1, sx: 1, y: 0 }, 300, 11);
      body.sy.vel -= 2.2;
      body.sx.vel += 1.6;
    }
    if (winner === null) return;
    const won = this.bodies[winner];
    const lost = this.bodies[winner === 'me' ? 'opponent' : 'me'];
    this.after(160, () => {
      won.to({ sy: 0.82, sx: 1.14, y: 4 }, 1100, 38);
    });
    this.after(280, () => {
      won.to({ sy: 1, sx: 1, y: 0 }, 300, 9);
      won.y.vel -= 520;
      won.sy.vel += 2.4;
    });
    this.after(200, () => lost.to({ rot: 9, sy: 0.92, sx: 1.04, y: 4 }, 120, 16));
    if (winnerKind !== null) this.rain(winnerKind);
  }

  /** Back to the live pose: everything home. */
  settle(): void {
    for (const body of Object.values(this.bodies)) body.to({ rot: 0, sy: 1, sx: 1, y: 0 }, 160, 18);
  }

  dispose(): void {
    this.disposed = true;
    this.clearTimers();
    this.stopKeys();
    if (this.frameId !== 0 && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.frameId);
    }
    for (const drop of this.drops) drop.el.remove();
    this.drops.length = 0;
  }

  /* ------------------------------------------------------------------ */

  private after(ms: number, run: () => void): void {
    this.timers.push(setTimeout(run, ms));
  }

  private clearTimers(): void {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers = [];
  }

  /** The nearest coin of `kind` ahead of the front, always turning the same way. */
  private bringToFront(kind: RpsHandKind): Coin {
    let best: { coin: Coin; hop: number } | null = null;
    this.coins.forEach((coin, i) => {
      if (coin.kind !== kind) return;
      const tau = Math.PI * 2;
      const hop = (((Math.PI / 2 - (this.base.t + i * SLOT)) % tau) + tau) % tau;
      if (best === null || hop < best.hop) best = { coin, hop };
    });
    const found = best as { coin: Coin; hop: number } | null;
    if (found === null) {
      return { el: this.parts.ring, kind, pop: spring(1), wobble: 0 };
    }
    this.base.t += found.hop;
    return found.coin;
  }

  private keysFor(kind: RpsHandKind): HTMLElement[] {
    return [
      ...this.parts.keysRoot.querySelectorAll<HTMLElement>(
        `[data-testid="rps-tile-${kind}"], [data-rps-key="${kind}"]`,
      ),
    ];
  }

  private strike(kind: RpsHandKind, accent = false): void {
    const now = Date.now();
    // One key never lights twice inside a third of a second (WCAG 2.3.1).
    if (now - (this.keyLast.get(kind) ?? 0) < 340) return;
    this.keyLast.set(kind, now);
    const colour = KEY_COLOUR[kind];
    for (const el of this.keysFor(kind)) {
      if (typeof el.animate !== 'function') continue;
      el.animate(
        [
          {
            backgroundColor: colour,
            transform: 'translateY(3px) scale(.95)',
            boxShadow: `0 0 ${accent ? 28 : 16}px ${colour}`,
          },
          {
            backgroundColor: colour,
            transform: 'translateY(0) scale(1)',
            boxShadow: `0 0 ${accent ? 18 : 8}px ${colour}`,
            offset: 0.35,
          },
          { transform: 'translateY(0) scale(1)' },
        ],
        { duration: accent ? 420 : 300, easing: 'cubic-bezier(.2,.7,.3,1)' },
      );
    }
  }

  private startKeys(): void {
    if (this.keysOn) return;
    this.keysOn = true;
    this.keyGap = 170;
    const tick = (): void => {
      if (!this.keysOn) return;
      this.strike(RPS_HANDS[this.keyIndex % 3] ?? 'rock');
      this.keyIndex += 1;
      this.keyTimer = setTimeout(tick, Math.max(this.keyGap, MIN_KEY_GAP_MS));
    };
    tick();
  }

  private stopKeys(): void {
    this.keysOn = false;
    clearTimeout(this.keyTimer);
  }

  private rain(kind: RpsHandKind): void {
    const template = this.parts.drops[kind];
    const width = this.parts.rain.clientWidth;
    for (let n = 0; n < RAIN_DROPS; n += 1) {
      this.after(n * 38 + rand(0, 30), () => {
        const el = template.cloneNode(true) as HTMLElement;
        const size = rand(13, 20);
        el.hidden = false;
        el.removeAttribute('data-drop-template');
        el.style.width = `${size}px`;
        el.style.height = `${size}px`;
        this.parts.rain.appendChild(el);
        this.drops.push({
          el,
          x: rand(0, width),
          y: rand(-60, -10),
          vy: rand(70, 130),
          r: rand(6, 16),
          w: rand(3, 6) * (Math.random() < 0.5 ? -1 : 1),
          phase: rand(0, Math.PI * 2),
          spin: rand(-200, 200),
          age: 0,
        });
      });
    }
  }

  private readonly frame = (now: number): void => {
    if (this.disposed) return;
    const dt = this.last === 0 ? 1 / 60 : Math.min(0.05, (now - this.last) / 1000);
    this.last = now;
    const h = dt / 4;
    for (const body of Object.values(this.bodies)) for (let i = 0; i < 4; i += 1) body.frame(h);
    this.ringFrame(now, h);
    this.rainFrame(dt);
    this.frameId = requestAnimationFrame(this.frame);
  };

  private ringFrame(now: number, h: number): void {
    if (this.ringAuto && now > this.ringNext) {
      this.ringNext = now + this.ringGap;
      this.base.t += SLOT;
    }
    for (let i = 0; i < 4; i += 1) {
      step(this.base, h);
      step(this.show, h);
      for (const coin of this.coins) step(coin.pop, h);
    }
    const { ring } = this.parts;
    const width = ring.clientWidth;
    const height = ring.clientHeight;
    const scale = clamp(Math.min(width / 700, height / 150), 0.45, 1);
    const cx = width / 2;
    const cy = height * 0.5;
    const rx = Math.min(width * 0.14, 112);
    const ry = height * 0.12;
    const shown = Math.max(0, this.show.v);
    const t = now / 1000;
    const lean = clamp(-this.base.vel * 7, -22, 22);
    const placed = this.coins.map((coin, i) => {
      const a = this.base.v + i * SLOT;
      const depth = (Math.sin(a) + 1) / 2;
      // The coin passing the front swells half again; its neighbours a slot
      // away keep their size (cos 60°^6 ≈ 0.016), so the signs take turns.
      const front = Math.max(0, Math.sin(a)) ** 6;
      const wob = Math.sin(t * 2.1 + coin.wobble);
      const size =
        scale * (0.38 + 0.62 * depth) * (1 + FRONT_GROW * front) * coin.pop.v * (0.4 + 0.6 * shown);
      return {
        coin,
        a,
        depth,
        wob,
        size,
        x: cx + Math.cos(a) * rx * (0.6 + 0.4 * shown),
        y: cy + Math.sin(a) * ry + wob * 2.5 - (1 - shown) * 30,
      };
    });
    // Keep the whole ring below the site's sticky header and inside the arena:
    // the highest coin's top edge never rises above `clear`.
    const headerBottom = this.header?.getBoundingClientRect().bottom ?? 0;
    const clear = Math.max(0, headerBottom - ring.getBoundingClientRect().top) + 8;
    const highest = Math.min(...placed.map((p) => p.y - (COIN_PX / 2) * p.size));
    const want = clamp(clear - highest, 0, height);
    this.drop += (want - this.drop) * Math.min(1, h * 4 * 12);
    for (const { coin, a, depth, wob, size, x, y: rest } of placed) {
      const y = rest + this.drop;
      coin.el.style.transform =
        `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) scale(${size.toFixed(3)}) ` +
        `rotateY(${(Math.cos(a) * 22).toFixed(1)}deg) rotate(${(lean + wob * 3).toFixed(1)}deg)`;
      coin.el.style.zIndex = String(Math.round(depth * 100));
      coin.el.style.filter =
        depth < 0.55
          ? `blur(${((0.55 - depth) * 6).toFixed(2)}px) brightness(${(0.7 + 0.55 * depth).toFixed(2)})`
          : 'none';
      coin.el.style.opacity = String(Math.min(1, shown * 1.4) * (0.6 + 0.4 * depth));
    }
  }

  private rainFrame(dt: number): void {
    const height = this.parts.rain.clientHeight;
    for (let i = this.drops.length - 1; i >= 0; i -= 1) {
      const drop = this.drops[i];
      if (drop === undefined) continue;
      drop.age += dt;
      drop.vy = Math.min(drop.vy + 90 * dt, 190);
      drop.y += drop.vy * dt;
      const a = drop.phase + drop.age * drop.w;
      const x = drop.x + Math.cos(a) * drop.r;
      const y = drop.y + Math.sin(a) * drop.r;
      const fade = Math.min(1, drop.age * 4) * clamp((height - y) / 60, 0, 1);
      drop.el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) rotate(${(drop.spin * drop.age).toFixed(0)}deg)`;
      drop.el.style.opacity = fade.toFixed(2);
      if (y > height + 20) {
        drop.el.remove();
        this.drops.splice(i, 1);
      }
    }
  }
}

/** Each key's colour when it lights: the sign's own (`RpsCharacter`'s bodies). */
const KEY_COLOUR: Readonly<Record<RpsHandKind, string>> = {
  rock: 'var(--color-ember-500)',
  paper: 'var(--color-regolith-800)',
  scissors: 'var(--color-uv-500)',
};
