/**
 * The arena's sound cues (P62 · TASK-062).
 *
 * Synthesised with the Web Audio API rather than loaded: no media file, so
 * nothing to host on the CDN and no `media-src` change to the CSP, and the
 * whole soundboard is a few dozen lines a test can drive with a fake context.
 * Every cue is short and low; the arena is a thirty-minute window, not a slot
 * machine.
 *
 * Browsers refuse to start audio before a user gesture. The context is created
 * lazily on the first cue — which always follows a click or a key — and
 * resumed if the browser suspended it. Mute is a viewer preference
 * (`lib/client/preference.ts`), read at every cue so that the board holds no
 * copy of it.
 */

import type { RpsFeedback } from '@jeiger/ui';

import { definePreference } from '@/lib/client/preference';

export type SoundCue = RpsFeedback | 'win' | 'loss' | 'draw' | 'emote';

/** The subset of `AudioContext` a cue needs, so a test supplies a fake. */
export interface AudioContextLike {
  readonly currentTime: number;
  readonly state: string;
  readonly destination: AudioNode;
  resume(): Promise<void>;
  createOscillator(): OscillatorNode;
  createGain(): GainNode;
}

export interface Soundboard {
  play(cue: SoundCue): void;
}

/** Whether the viewer muted the arena. Remembered per browser. */
export const mutedPreference = definePreference('jeiger.rps.muted');

/** Each cue as (frequency Hz, seconds) steps, played back to back. */
const CUES: Readonly<Record<SoundCue, readonly (readonly [number, number])[]>> = {
  select: [[440, 0.06]],
  commit: [
    [392, 0.07],
    [523, 0.1],
  ],
  reveal: [
    [523, 0.06],
    [659, 0.06],
    [784, 0.1],
  ],
  win: [
    [523, 0.09],
    [659, 0.09],
    [784, 0.09],
    [1047, 0.18],
  ],
  loss: [
    [392, 0.12],
    [330, 0.12],
    [262, 0.22],
  ],
  draw: [
    [440, 0.1],
    [440, 0.1],
  ],
  emote: [[880, 0.05]],
};

const GAIN = 0.08;

function defaultContext(): AudioContextLike | undefined {
  const Ctor = (globalThis as { AudioContext?: new () => AudioContextLike }).AudioContext;
  return Ctor === undefined ? undefined : new Ctor();
}

export function createSoundboard(
  createContext: () => AudioContextLike | undefined = defaultContext,
  isMuted: () => boolean = mutedPreference.read,
): Soundboard {
  let context: AudioContextLike | undefined;

  return {
    play(cue: SoundCue): void {
      if (isMuted()) return;
      context ??= createContext();
      if (context === undefined) return;
      if (context.state === 'suspended') void context.resume().catch(() => undefined);

      let at = context.currentTime;
      for (const [frequency, seconds] of CUES[cue]) {
        const oscillator = context.createOscillator();
        const gain = context.createGain();
        oscillator.type = 'triangle';
        oscillator.frequency.value = frequency;
        gain.gain.setValueAtTime(GAIN, at);
        gain.gain.exponentialRampToValueAtTime(0.0001, at + seconds);
        oscillator.connect(gain);
        gain.connect(context.destination);
        oscillator.start(at);
        oscillator.stop(at + seconds);
        at += seconds;
      }
    },
  };
}
