/**
 * The arena's haptic and sound cues (P63 · TASK-063; PDD §9.3 "sound").
 *
 * ## Sounds are generated assets, not media somebody recorded
 *
 * `apps/web` synthesises its cues with the Web Audio API — a few triangle-wave
 * steps per cue. A phone has no oscillator to hand (`expo-audio` plays a
 * source), so the **same cue table** is rendered once into small PCM files by
 * `scripts/synthesise-sounds.mjs` and committed under `assets/sounds/`. The
 * generator is deterministic and `test/sounds.test.ts` re-renders every file
 * and compares bytes, so the assets cannot drift from the table that made
 * them, and nothing is hosted, fetched or licensed.
 *
 * ## Haptics follow the OS, sound follows the viewer
 *
 * A haptic is the phone's own vocabulary and the OS already honours its
 * system-wide setting, so every cue taps unless the platform refuses. Sound
 * has a mute of its own (`mutedPreference`), read at every cue so this module
 * holds no copy of it, and it never plays over the silent switch
 * (`playsInSilentMode: false`) — the arena is a thirty-minute window, not a
 * slot machine.
 *
 * Every native call is best-effort: a cue that cannot play must never fail
 * the move it decorates.
 */

import { createAudioPlayer, setAudioModeAsync, type AudioPlayer } from 'expo-audio';
import * as Haptics from 'expo-haptics';
import type { RpsFeedback } from '@jeiger/ui-native';

import { definePreference } from './preferences';

import commitSound from '../../../assets/sounds/commit.wav';
import drawSound from '../../../assets/sounds/draw.wav';
import emoteSound from '../../../assets/sounds/emote.wav';
import lossSound from '../../../assets/sounds/loss.wav';
import revealSound from '../../../assets/sounds/reveal.wav';
import selectSound from '../../../assets/sounds/select.wav';
import winSound from '../../../assets/sounds/win.wav';

export type SoundCue = RpsFeedback | 'win' | 'loss' | 'draw' | 'emote';

/** The rendered cue per name — Metro asset ids. */
export const SOUND_ASSETS: Readonly<Record<SoundCue, number>> = {
  select: selectSound,
  commit: commitSound,
  reveal: revealSound,
  win: winSound,
  loss: lossSound,
  draw: drawSound,
  emote: emoteSound,
};

/** Whether the viewer muted the arena. Remembered on the device. */
export const mutedPreference = definePreference('rps_muted');

/** The subset of `expo-audio`'s player a cue needs, so a test supplies a fake. */
export interface PlayerLike {
  play(): void;
  seekTo(seconds: number): Promise<void>;
  remove(): void;
}

export interface FeedbackDeps {
  readonly haptic: (cue: SoundCue) => Promise<void>;
  readonly createPlayer: (asset: number) => PlayerLike;
  readonly isMuted: () => boolean;
}

export interface Feedback {
  /** Tap and, unless muted, play the cue. Never throws. */
  cue(cue: SoundCue): void;
  dispose(): void;
}

/** The phone's vocabulary for each cue. */
async function osHaptic(cue: SoundCue): Promise<void> {
  switch (cue) {
    case 'select':
      return Haptics.selectionAsync();
    case 'commit':
      return Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    case 'win':
      return Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    case 'loss':
      return Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    case 'draw':
      return Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
    default:
      return Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  }
}

let audioModeSet = false;
function osPlayer(asset: number): PlayerLike {
  if (!audioModeSet) {
    audioModeSet = true;
    void setAudioModeAsync({ playsInSilentMode: false, interruptionMode: 'mixWithOthers' }).catch(
      () => undefined,
    );
  }
  const player: AudioPlayer = createAudioPlayer(asset);
  return player;
}

export const DEFAULT_FEEDBACK_DEPS: FeedbackDeps = {
  haptic: osHaptic,
  createPlayer: osPlayer,
  isMuted: mutedPreference.read,
};

export function createFeedback(deps: FeedbackDeps = DEFAULT_FEEDBACK_DEPS): Feedback {
  const players = new Map<SoundCue, PlayerLike>();

  return {
    cue(cue) {
      void deps.haptic(cue).catch(() => undefined);
      if (deps.isMuted()) return;
      try {
        let player = players.get(cue);
        if (player === undefined) {
          player = deps.createPlayer(SOUND_ASSETS[cue]);
          players.set(cue, player);
        }
        // Rewind first: a cue played twice inside its own length would
        // otherwise be one play, and a select tapped three times is three.
        void player
          .seekTo(0)
          .then(() => player.play())
          .catch(() => undefined);
      } catch {
        // No audio on this device; the haptic already happened.
      }
    },
    dispose() {
      for (const player of players.values()) {
        try {
          player.remove();
        } catch {
          // Already gone.
        }
      }
      players.clear();
    },
  };
}
