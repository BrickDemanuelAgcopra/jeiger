/**
 * The arena as a page of its own, for the phone app (TASK-302, PRD §12 q1505).
 *
 * The app plays the very same round the website does: this is the website's
 * `FaceOffMotion` and `Hall` without React, bundled by
 * `scripts/build-phone-arena.mjs` into one HTML document that the app carries
 * and opens offline in a web view. `apps/mobile/src/components/play/FaceOff.tsx`
 * is the other side: it owns the clock and sends one `PhoneArenaState` at a
 * time; this draws it, and says back only that it is ready or cannot draw.
 *
 * It decides nothing. Who won arrives in `round.seats`, from the server's
 * result, exactly as it does on the website.
 */
import type { PhoneArenaEvent, PhoneArenaScene, PhoneArenaState } from '@jeiger/contracts';

import { DEFAULT_GLOW } from '@/lib/game/default-glow';
import { FaceOffMotion, type FaceOffWords } from '@/components/play/face-off-motion';
import { Hall, type HallLook } from '@/components/play/hall';
import { hallColours, resolveLook } from '@/components/play/hall-look';

declare global {
  // The web view's own bridge, and this page's one door.
  var ReactNativeWebView: { postMessage: (message: string) => void } | undefined;
  var jeigerArena: { set: (state: PhoneArenaState) => void } | undefined;
  /** The called words, put in the page by the build from `messages/en.json`. */
  var jeigerArenaWords: FaceOffWords;
}

const say = (type: PhoneArenaEvent['type']): void =>
  globalThis.ReactNativeWebView?.postMessage(JSON.stringify({ type } satisfies PhoneArenaEvent));

function part<T extends Element>(name: string, kind: new () => T): T {
  const el = document.querySelector(`[data-arena="${name}"]`);
  if (!(el instanceof kind)) throw new Error(`the arena page has no ${name}`);
  return el;
}

class PhoneArena {
  private readonly stage = part('stage', HTMLElement);
  private readonly probe = part('probe', HTMLElement);
  private readonly motion: FaceOffMotion;
  private painted: string;
  private playing: number | null = null;

  constructor(state: PhoneArenaState) {
    this.painted = JSON.stringify(state.scene);
    const hall = Hall.on(
      part('back', HTMLCanvasElement),
      part('front', HTMLCanvasElement),
      this.look(state.scene),
      false,
    );
    if (hall === null) throw new Error('no canvas');
    const [me, opponent] = [part('me', HTMLElement), part('opponent', HTMLElement)];
    const [mine, theirs] = [me.querySelector('svg'), opponent.querySelector('svg')];
    if (mine === null || theirs === null) throw new Error('no characters');
    this.motion = new FaceOffMotion({
      keysRoot: this.stage,
      stage: this.stage,
      seats: { me, opponent },
      characters: { me: mine, opponent: theirs },
      ring: part('ring', HTMLElement),
      call: part('call', HTMLElement),
      hall,
      words: globalThis.jeigerArenaWords,
    });
    this.motion.resize();
    new ResizeObserver(() => this.motion.resize()).observe(this.stage);
  }

  set(state: PhoneArenaState): void {
    const scene = JSON.stringify(state.scene);
    if (scene !== this.painted) {
      this.painted = scene;
      this.motion.setLook(this.look(state.scene));
    }
    this.motion.follow(state.live, state.picked);
    const next = state.round?.cycleNo ?? null;
    if (next !== this.playing) {
      this.playing = next;
      if (state.round === null) this.motion.settle();
      else this.motion.play(state.round.seats);
    }
    if (state.round === null) this.motion.setArmed(state.armed);
  }

  private look({ skin, hands, ...rest }: PhoneArenaScene): HallLook {
    const colours = hallColours({
      ...rest,
      skin: { ...skin, glow: skin.glow ?? DEFAULT_GLOW },
      hands: { me: hands.me ?? DEFAULT_GLOW, opponent: hands.opponent ?? DEFAULT_GLOW },
    });
    return resolveLook(colours, this.probe);
  }
}

let arena: PhoneArena | undefined;

globalThis.jeigerArena = {
  set: (state) => {
    try {
      arena ??= new PhoneArena(state);
      arena.set(state);
    } catch {
      say('failed');
    }
  },
};

// The room's colours are mixed in the browser; one too old to mix them, or to
// draw a rounded person, gets the 2D arena instead of a black one.
const draws =
  CSS.supports('color', 'color-mix(in oklab, red, blue)') &&
  'roundRect' in CanvasRenderingContext2D.prototype &&
  'toSorted' in Array.prototype;
say(draws ? 'ready' : 'failed');
