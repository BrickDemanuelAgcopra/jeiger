/**
 * The soundboard (P62 · TASK-062): synthesised, mutable, and silent under mute.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createSoundboard, mutedPreference, type AudioContextLike } from '@/lib/game/sound';

function fakeContext(): AudioContextLike & { started: number; resumed: number } {
  const context = {
    currentTime: 0,
    state: 'suspended',
    destination: {} as AudioNode,
    started: 0,
    resumed: 0,
    async resume() {
      context.resumed += 1;
      context.state = 'running';
    },
    createOscillator() {
      return {
        type: 'sine',
        frequency: { value: 0 },
        connect: () => undefined,
        start: () => {
          context.started += 1;
        },
        stop: () => undefined,
      } as unknown as OscillatorNode;
    },
    createGain() {
      return {
        gain: { setValueAtTime: () => undefined, exponentialRampToValueAtTime: () => undefined },
        connect: () => undefined,
      } as unknown as GainNode;
    },
  };
  return context;
}

describe('createSoundboard', () => {
  beforeEach(() => {
    window.localStorage.clear();
    mutedPreference.write(false);
  });

  it('creates the context on the first cue, resumes it, and plays one oscillator per step', () => {
    const context = fakeContext();
    const create = vi.fn(() => context);
    const board = createSoundboard(create);
    expect(create).not.toHaveBeenCalled();

    board.play('select');
    expect(create).toHaveBeenCalledTimes(1);
    expect(context.resumed).toBe(1);
    expect(context.started).toBe(1);

    board.play('win');
    expect(create).toHaveBeenCalledTimes(1);
    expect(context.started).toBe(5);
  });

  it('plays nothing while muted, and the preference is remembered', () => {
    const context = fakeContext();
    const board = createSoundboard(() => context);
    mutedPreference.write(true);
    board.play('commit');
    expect(context.started).toBe(0);
    expect(window.localStorage.getItem('jeiger.rps.muted')).toBe('true');

    mutedPreference.write(false);
    board.play('reveal');
    expect(context.started).toBe(3);
  });

  it('is silent, not broken, where there is no audio at all', () => {
    const board = createSoundboard(() => undefined);
    expect(() => board.play('loss')).not.toThrow();
  });
});
