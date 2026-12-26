/**
 * The face-off's motion (PRD §12 q1345, q1502): springs, not keyframes.
 *
 * One frame loop moves everything in the arena that is not React's:
 *
 * - **The two characters** (`RpsRig`). A chosen hand swells to twice its size
 *   and says hello; a sealed one dozes as a fist. Poke one, or drag it and let
 *   go; their eyes follow the pointer.
 * - **The round.** On a decided cycle both fists jump on "rock, paper,
 *   scissors", bigger each time, and throw. The two signs then box for about
 *   seven seconds (`RPS_BOUT`: jabs, hooks, kicks, an uppercut, a flying kick,
 *   as many landed by one as by the other), lock together, strain and burst
 *   into little signs that rain on the floor, and the winner climbs out of the
 *   smoke. On a draw nobody bursts: they bounce apart.
 * - **The hall** (`hall.ts`) they stand in, whose camera leans with the pointer
 *   and whose crowd gets louder with the round.
 * - **The ring.** Six glossy coins of the three signs orbit over the seats
 *   from this viewer's Commit until the round starts, in turn, so they never
 *   hint at a pick.
 * - **The keys.** From the commit until the winner is declared, the three
 *   pick tiles light in their own colours one after another, like a piano.
 *   Round-robin, so one key lights at most about three times a second
 *   (WCAG 2.3.1). The arena itself flashes twice in a round, over seven seconds
 *   apart.
 *
 * Imperative on purpose: sixty writes a second through React state would
 * re-render the arena every frame. The component owns the DOM; this writes
 * `style`, the drawings' own attributes and one word of text. It is told who
 * won. Never created under reduced motion.
 */

import { RPS_HANDS, type RpsHandKind, type SeatView } from '@jeiger/contracts';
import {
  BOUT_CLINCH_S,
  BOUT_S,
  BOUT_SIZE,
  FRAME_GAP_MS,
  RIG_BEAT_S,
  RIG_THROW_S,
  RPS_BOUT,
  RPS_MOVES,
  RpsRig,
  stepRigs,
} from '@jeiger/ui';

import type { Hall, HallLook, Side } from '@/components/play/hall';

const BEAT_MS = RIG_BEAT_S * 1_000;
/** Three beats, then drawn down for the throw. */
export const PUMP_UP_MS = BEAT_MS * 3 + 240;
/** When the bout starts: the throw has landed. */
const BOUT_AT_MS = PUMP_UP_MS + RIG_THROW_S * 1_000;
/** The last blow, then they part (a draw) or clinch, strain and burst. */
export const DRAWN_AT_MS = BOUT_AT_MS + BOUT_CLINCH_S * 1_000 + 250;
export const BURST_AT_MS = BOUT_AT_MS + BOUT_S * 1_000;
/** Where they have worked their way round to, by seconds into the bout: each seat's x and z. */
const FOOTWORK = [
  [0.1, [-1, 4.35], [1, 4.35]],
  [1.3, [-0.85, 4.2], [1.12, 4.6]],
  [2.2, [-1.1, 4.65], [0.88, 4.2]],
  [3.2, [-1, 4.85], [0.98, 4.25]],
  [3.75, [-0.86, 4.3], [1.12, 4.6]],
  [4.3, [-1.04, 4.4], [1.04, 4.4]],
  [BOUT_CLINCH_S, [-0.98, 4.3], [0.98, 4.3]],
] as const;
/** The smoke has it to itself for a moment before the winner climbs out. */
const EMERGE_AT_MS = BURST_AT_MS + 220;
/** Long enough to look at who won, then the seats follow the live pose again. */
export const SHOW_WINNER_MS = 2_800;
export const SHOW_DRAW_MS = 2_200;
/** A decided cycle to the result card: the winner is out and has bounced twice. */
export const ROUND_HOLD_MS = EMERGE_AT_MS + 1_500;
/** The longest a round holds the seats. */
export const ROUND_MS = BURST_AT_MS + SHOW_WINNER_MS;

const RING_COINS = 6;
const SLOT = (Math.PI * 2) / RING_COINS;
/** The ring coin's drawn size in px, before the arena's own scale. */
export const COIN_PX = 84;
/** How much bigger the coin at the front of the ring grows (about a third). */
const FRONT_GROW = 0.35;
const RING_GAP_MS = 520;
/** Between keys: three of them, so one lights about twice a second. */
const KEY_GAP_MS = 170;
/** How big they stand between rounds, against the 2 they grow to. */
export const AT_EASE = 1.35;
/** A character's box in px at scale 1, and where in it the feet are. */
export const SEAT_PX = { width: 165, feetX: 82.5, feetY: 191 } as const;
/** The drawing is 240 units across. */
const UNITS_PER_PX = 240 / SEAT_PX.width;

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

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const rand = (lo: number, hi: number): number => lo + Math.random() * (hi - lo);

interface Coin {
  readonly el: HTMLElement;
  readonly pop: Spring;
  readonly wobble: number;
}

/** The words over the arena: said to the eye only, the HUD and the card say it in full. */
export interface FaceOffWords extends Readonly<Record<RpsHandKind, string>> {
  readonly shoot: string;
  readonly fight: string;
  readonly win: string;
  readonly loss: string;
  readonly draw: string;
}

export interface FaceOffMotionParts {
  /** Where the pick keys are looked up: the arena, so the panel's tiles are found too. */
  readonly keysRoot: HTMLElement;
  /** The box the hall is painted in. */
  readonly stage: HTMLElement;
  readonly seats: Readonly<Record<Side, HTMLElement>>;
  readonly characters: Readonly<Record<Side, SVGSVGElement>>;
  readonly ring: HTMLElement;
  readonly call: HTMLElement;
  readonly hall: Hall;
  readonly words: FaceOffWords;
}

/** Both seats' signs and which of them the server says won, if either. */
export interface Shot {
  readonly me: SeatView;
  readonly opponent: SeatView;
}

const SIDES = ['me', 'opponent'] as const;

export class FaceOffMotion {
  private readonly rigs: Record<Side, RpsRig>;
  private readonly coins: Coin[];
  private readonly base = spring(Math.PI / 2, 110, 13);
  private readonly show = spring(0, 140, 18);
  private ringAuto = false;
  private ringNext = 0;
  private armed = false;
  private keysOn = false;
  private keyIndex = 0;
  private readonly keyLast = new Map<RpsHandKind, number>();
  private keyTimer: ReturnType<typeof setTimeout> | undefined;
  private timers: ReturnType<typeof setTimeout>[] = [];
  private frameId = 0;
  private last = 0;
  private frames = 0;
  private disposed = false;
  private playing = false;
  private live: Shot | null = null;
  private picked: RpsHandKind | null = null;
  private calledAt = 0;
  /** A blow holds both characters for an instant; the time it took is caught up after. */
  private held = 0;
  private owed = 0;
  /** The pointer in the stage's own px, and when it last moved. */
  private pointer = { x: 0, y: 0, at: Number.NEGATIVE_INFINITY };
  private readonly cleanups: (() => void)[] = [];
  /** The site's sticky header, which the ring keeps clear of. */
  private readonly header: HTMLElement | null =
    typeof document === 'undefined'
      ? null
      : document.querySelector<HTMLElement>('[data-slot="app-header"]');
  /** How far the ring has moved down to clear the header (eased). */
  private drop = 0;

  constructor(private readonly parts: FaceOffMotionParts) {
    this.rigs = {
      me: new RpsRig(parts.characters.me, 'rock', { gaze: [0.8, -0.3], first: true }),
      opponent: new RpsRig(parts.characters.opponent, 'rock', {
        gaze: [0.8, 0.3],
        mirrored: true,
      }),
    };
    this.coins = [...parts.ring.querySelectorAll<HTMLElement>('[data-ring-coin]')].map((el) => ({
      el,
      pop: spring(1, 420, 16),
      wobble: rand(0, 10),
    }));
    for (const side of SIDES) this.hold(side);
    const follow = (event: PointerEvent): void => {
      const box = parts.stage.getBoundingClientRect();
      this.pointer = { x: event.clientX - box.x, y: event.clientY - box.y, at: performance.now() };
    };
    globalThis.addEventListener('pointermove', follow, { passive: true });
    this.cleanups.push(() => globalThis.removeEventListener('pointermove', follow));
    parts.hall.home();
    if (typeof requestAnimationFrame === 'function') {
      this.frameId = requestAnimationFrame(this.frame);
    }
  }

  /** What the seats do between rounds: the live pose, and this viewer's unsent choice. */
  follow(live: Shot, picked: RpsHandKind | null): void {
    const chosen = picked !== this.picked;
    this.live = live;
    this.picked = picked;
    if (!this.playing) this.rest(chosen);
  }

  setLook(look: HallLook): void {
    this.parts.hall.setLook(look);
  }

  /** The viewer has committed (or a round is playing): the ring and the keys play. */
  setArmed(armed: boolean): void {
    if (armed === this.armed) return;
    this.armed = armed;
    this.show.t = armed && !this.playing ? 1 : 0;
    this.ringAuto = armed && !this.playing;
    this.ringNext = 0;
    if (armed) this.startKeys();
    else this.stopKeys();
  }

  /** A cycle was decided: play it. `shot` is the server's result, seat by seat. */
  play(shot: Shot): void {
    this.clearTimers();
    this.playing = true;
    this.setArmed(true);
    // The coins gather in and leave; the characters need the room.
    this.show.t = 0;
    this.ringAuto = false;
    this.comeIntoView();
    const { hall, words } = this.parts;
    const winner = SIDES.find((side) => shot[side].act === 'win') ?? null;
    hall.square();
    for (const side of SIDES) {
      const rig = this.rigs[side];
      rig.drawn = winner === null;
      rig.size = 2;
      rig.set('pump', 'idle', 'rock');
    }
    RPS_HANDS.forEach((kind, i) => {
      this.after(BEAT_MS * i, () => this.say(words[kind]));
      this.after(BEAT_MS * (i + 0.9), () => {
        hall.stamp(BEAT_MS * (i + 0.9) * 0.001);
        this.strike(kind, true);
      });
    });
    this.after(PUMP_UP_MS, () => {
      this.say(words.shoot);
      hall.thrown();
      for (const side of SIDES) this.rigs[side].set('fight', 'idle', shot[side].kind);
    });
    this.box();
    if (winner === null) {
      this.after(DRAWN_AT_MS, () => {
        this.stopKeys();
        hall.apart();
        this.say(words.draw);
        for (const side of SIDES) {
          this.rigs[side].size = 1.7;
          this.rigs[side].set('draw', 'idle');
        }
      });
      return;
    }
    this.after(BURST_AT_MS, () => {
      this.stopKeys();
      hall.explode(winner);
      for (const side of SIDES) {
        const rig = this.rigs[side];
        rig.size = 0;
        rig.glow = 0;
        rig.place('grow', 0);
        rig.set('gone', 'idle');
      }
    });
    this.after(EMERGE_AT_MS, () => {
      const rig = this.rigs[winner];
      hall.crown(winner);
      rig.size = 2;
      rig.place('grow', 0.1, 9);
      rig.place('lean', winner === 'me' ? -150 : 150);
      rig.place('y', 30);
      rig.set('emerge', 'happy');
      this.say(winner === 'me' ? words.win : words.loss);
    });
  }

  /** Stage the bout the rigs are fighting: where they stand, and what each blow does to the room. */
  private box(): void {
    const { hall, seats, words } = this.parts;
    const at = (seconds: number, run: () => void): void =>
      this.after(BOUT_AT_MS + seconds * 1_000, run);
    at(0.12, () => {
      this.say(words.fight);
      hall.cheer(0.72);
    });
    at(0.95, () => this.say(''));
    at(4.2, () => hall.cheer(0.88));
    for (const [seconds, me, opponent] of FOOTWORK) at(seconds, () => hall.meet(me, opponent));
    for (const blow of RPS_BOUT) {
      // Whoever swings is in front.
      at(blow.at, () => {
        seats.me.style.zIndex = blow.by === 'second' ? '1' : '2';
        seats.opponent.style.zIndex = blow.by === 'second' ? '2' : '1';
      });
      if (blow.ducked === true) continue;
      const { lands, hit } = RPS_MOVES[blow.move];
      const hard = blow.move !== 'jab';
      at(blow.at + lands + 0.03, () => {
        const on = blow.by === 'both' ? null : blow.by === 'first' ? 'opponent' : 'me';
        hall.land(on, hit.height, BOUT_SIZE, hard);
        this.held = hard ? 0.075 : 0.03;
      });
    }
  }

  /**
   * On a phone the Commit is below the arena, so pressing it leaves the page
   * scrolled past the fight. Bring the arena back under the header, and only then.
   */
  private comeIntoView(): void {
    const { top } = this.parts.stage.getBoundingClientRect();
    const clear = (this.header?.getBoundingClientRect().bottom ?? 0) + 8;
    if (top < clear - 4) globalThis.scrollBy({ top: top - clear, behavior: 'smooth' });
  }

  /** The characters' own time: stopped for an instant by a blow, then a little fast until even. */
  private bodyTime(dt: number): number {
    if (this.held > 0) {
      this.held -= dt;
      this.owed += dt * 0.9;
      return dt * 0.1;
    }
    const extra = Math.min(this.owed, dt * 0.4);
    this.owed -= extra;
    return dt + extra;
  }

  /** The round is over: back to the live pose. */
  settle(): void {
    this.clearTimers();
    this.playing = false;
    this.armed = false;
    this.stopKeys();
    this.show.t = 0;
    this.ringAuto = false;
    this.held = 0;
    this.owed = 0;
    this.say('');
    for (const side of SIDES) {
      const rig = this.rigs[side];
      this.parts.seats[side].style.zIndex = '';
      if (rig.scale < 0.2) rig.place('grow', 0.05);
      rig.drawn = false;
    }
    this.rest(true);
  }

  /** The stage changed size. */
  resize(): void {
    this.parts.hall.resize(this.parts.stage.clientWidth, this.parts.stage.clientHeight);
  }

  dispose(): void {
    this.disposed = true;
    this.clearTimers();
    this.stopKeys();
    for (const clean of this.cleanups) clean();
    if (this.frameId !== 0 && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.frameId);
    }
  }

  /* ------------------------------------------------------------------ */

  /** Put both seats where the live pose has them. */
  private rest(again: boolean): void {
    const { live, picked } = this;
    if (live === null) return;
    // Only an open, unsent choice: once sealed the pose says so, and it is a fist.
    const choosing = picked !== null && live.me.act === 'idle';
    this.parts.hall.home(choosing);
    for (const side of SIDES) {
      const rig = this.rigs[side];
      const view = live[side];
      if (side === 'me' && choosing) {
        if (again) rig.set('hop', 'idle', picked);
        rig.size = 2;
        rig.set('swell', 'happy', picked);
      } else {
        rig.size = AT_EASE;
        rig.set(LIVE_ACT[view.act], view.mood, view.kind);
      }
    }
  }

  /** A character can be poked, or pulled about and let go. */
  private hold(side: Side): void {
    const el = this.parts.seats[side];
    const rig = this.rigs[side];
    const mirror = side === 'opponent' ? -1 : 1;
    let from: { x: number; y: number; moved: boolean } | null = null;
    const down = (event: PointerEvent): void => {
      from = { x: event.clientX, y: event.clientY, moved: false };
      el.setPointerCapture(event.pointerId);
    };
    const move = (event: PointerEvent): void => {
      if (from === null) return;
      const scale = UNITS_PER_PX / Math.max(0.2, this.parts.hall.seat(side).scale * rig.scale);
      const [x, y] = [(event.clientX - from.x) * scale, (event.clientY - from.y) * scale];
      if (Math.hypot(x, y) > 7) from.moved = true;
      if (from.moved) rig.drag = { x: pull(x) * mirror, y: Math.min(6, pull(y)) };
    };
    const up = (): void => {
      if (from === null) return;
      if (!from.moved) rig.poke();
      from = null;
      rig.drag = null;
    };
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    this.cleanups.push(() => {
      el.removeEventListener('pointerdown', down);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
    });
  }

  private say(word: string): void {
    this.parts.call.textContent = word;
    this.calledAt = performance.now();
  }

  private after(ms: number, run: () => void): void {
    this.timers.push(setTimeout(run, ms));
  }

  private clearTimers(): void {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers = [];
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
    for (const key of this.keysFor(kind)) {
      // The tile alone, so the light never washes out the word under it.
      const el = key.querySelector<HTMLElement>('[data-part="tile"]') ?? key;
      if (typeof el.animate !== 'function') continue;
      el.animate(
        [
          {
            transform: 'translateY(2px) scale(.97)',
            boxShadow: `0 0 0 1.5px ${colour}, 0 0 ${accent ? 26 : 16}px ${colour}`,
          },
          {
            transform: 'translateY(0) scale(1)',
            boxShadow: `0 0 0 1.5px ${colour}, 0 0 ${accent ? 16 : 8}px ${colour}`,
            offset: 0.35,
          },
          { transform: 'translateY(0) scale(1)', boxShadow: '0 0 0 0 transparent' },
        ],
        { duration: accent ? 420 : 300, easing: 'cubic-bezier(.2,.7,.3,1)' },
      );
    }
  }

  private startKeys(): void {
    if (this.keysOn) return;
    this.keysOn = true;
    const tick = (): void => {
      if (!this.keysOn) return;
      this.strike(RPS_HANDS[this.keyIndex % 3] ?? 'rock');
      this.keyIndex += 1;
      this.keyTimer = setTimeout(tick, KEY_GAP_MS);
    };
    tick();
  }

  private stopKeys(): void {
    this.keysOn = false;
    clearTimeout(this.keyTimer);
  }

  private readonly frame = (now: number): void => {
    if (this.disposed) return;
    if (now - this.last < FRAME_GAP_MS) {
      this.frameId = requestAnimationFrame(this.frame);
      return;
    }
    const dt = this.last === 0 ? 1 / 60 : Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    this.frames += 1;
    const { hall, stage } = this.parts;
    const watching = now - this.pointer.at < 2_500;
    this.watch(watching);
    stepRigs(
      SIDES.map((side) => this.rigs[side]),
      this.bodyTime(dt),
    );
    const lean = watching
      ? clamp(this.pointer.x / Math.max(1, stage.clientWidth) - 0.5, -0.7, 0.7)
      : 0;
    // A quiet room repaints every other frame; the characters never slow down.
    hall.frame(dt, lean, watching || hall.busy || this.frames % 2 === 0);
    for (const side of SIDES) {
      const at = hall.seat(side);
      placeSeat(this.parts.seats[side], at.x, at.y, at.scale * this.rigs[side].scale);
    }
    this.callFrame(now);
    this.ringFrame(now, dt / 4);
    this.frameId = requestAnimationFrame(this.frame);
  };

  /** Both characters look at the pointer while it is about. */
  private watch(watching: boolean): void {
    for (const side of SIDES) {
      const rig = this.rigs[side];
      if (!watching) {
        rig.lookAt(null);
        continue;
      }
      const at = this.parts.hall.seat(side);
      const x = this.pointer.x - at.x;
      const y = this.pointer.y - (at.y - 90 * at.scale * rig.scale);
      const far = Math.max(1, Math.hypot(x, y));
      const much = Math.min(1, far / 110) / far;
      rig.lookAt([x * much, y * much]);
    }
  }

  /** The word rises into place and settles. */
  private callFrame(now: number): void {
    const a = (now - this.calledAt) / 1000;
    const late = Math.exp(-a * 11);
    const size = 1 + late * Math.cos(a * 16) * 0.16;
    const { style } = this.parts.call;
    style.transform = `translateY(${(late * 14).toFixed(2)}px) scale(${size.toFixed(3)})`;
    style.opacity = clamp(a * 12, 0, 1).toFixed(2);
  }

  private ringFrame(now: number, h: number): void {
    if (this.ringAuto && now > this.ringNext) {
      this.ringNext = now + RING_GAP_MS;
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
      // The coin passing the front swells by a third; its neighbours a slot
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
}

/**
 * Stand a seat with its feet at a point. Sized by its width rather than scaled:
 * the seat is a layer of its own, and a scaled layer is a blurred one.
 */
export function placeSeat(el: HTMLElement, x: number, y: number, scale: number): void {
  const { style } = el;
  const width = `${(SEAT_PX.width * scale).toFixed(1)}px`;
  if (style.width !== width) style.width = width;
  style.transform = `translate(${(x - SEAT_PX.feetX * scale).toFixed(2)}px, ${(y - SEAT_PX.feetY * scale).toFixed(2)}px)`;
  style.visibility = scale < 0.02 ? 'hidden' : '';
}

/** How far a pulled character comes along: less and less, never past 70. */
const pull = (v: number): number => Math.sign(v) * 70 * (1 - Math.exp(-Math.abs(v) / 90));

/** The rig's act for each thing the live pose can say about a seat. */
const LIVE_ACT = {
  idle: 'rest',
  sealed: 'doze',
  pump: 'rest',
  win: 'win',
  lose: 'lose',
  draw: 'draw',
} as const;

/** Each key's colour when it lights: the sign's own (`RpsCharacter`'s bodies). */
const KEY_COLOUR: Readonly<Record<RpsHandKind, string>> = {
  rock: 'var(--color-ember-500)',
  paper: 'var(--color-regolith-800)',
  scissors: 'var(--color-uv-500)',
};
