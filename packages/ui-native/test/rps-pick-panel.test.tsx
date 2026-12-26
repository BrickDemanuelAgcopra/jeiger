import { RPS_SKIN_STEPS, type RpsClientMessage } from '@jeiger/contracts';
import { fireEvent, screen, waitFor } from '@testing-library/react-native';

import { cycleOpen, committedWaiting, revealPending, revealed } from '../src/fixtures/rps';
import { RpsPickPanel } from '../src/game/RpsPickPanel';
import { makeTheme } from '../src/theme';
import { THEMES, renderThemed } from './helpers';

/**
 * The controls both arenas share (P63 · TASK-063).
 *
 * `RpsArena2D`'s own suite still drives the tiles through the arena; this one
 * covers what the extraction added — the ids the 3D arena and Detox rely on,
 * the refusal a composer can raise, and the emote row — without a floor or a
 * ring around them.
 */

const HASH = '0'.repeat(64);
const NONCE = 'a'.repeat(32);

function composer() {
  return (intent: { kind: string; emote?: string }): RpsClientMessage => {
    if (intent.kind === 'commit') return { type: 'commit', hash: HASH };
    if (intent.kind === 'reveal') return { type: 'reveal', pick: 'rock', nonce: NONCE };
    return { type: 'emote', emote: intent.emote ?? 'gg' };
  };
}

describe('RpsPickPanel', () => {
  it.each(THEMES)(
    'renders the three tiles and the commit button under the %s theme',
    async (theme) => {
      await renderThemed(
        <RpsPickPanel state={cycleOpen} compose={composer()} onMessage={() => undefined} />,
        { theme },
      );
      expect(screen.getByTestId('rps-tile-rock')).toBeOnTheScreen();
      expect(screen.getByTestId('rps-tile-paper')).toBeOnTheScreen();
      expect(screen.getByTestId('rps-tile-scissors')).toBeOnTheScreen();
      expect(screen.getByTestId('rps-commit')).toBeOnTheScreen();
    },
  );

  it('scopes every id to the caller’s testID, so two panels on one screen stay distinct', async () => {
    await renderThemed(
      <RpsPickPanel
        state={cycleOpen}
        compose={composer()}
        onMessage={() => undefined}
        testID="arena-3d"
      />,
    );
    expect(screen.getByTestId('arena-3d-tile-rock')).toBeOnTheScreen();
    expect(screen.getByTestId('arena-3d-commit')).toBeOnTheScreen();
    expect(screen.queryByTestId('rps-commit')).toBeNull();
  });

  it('emits a commit carrying the composed hash and nothing else, with haptic and sound cues', async () => {
    const messages: RpsClientMessage[] = [];
    const haptics: string[] = [];
    const sounds: string[] = [];
    await renderThemed(
      <RpsPickPanel
        state={cycleOpen}
        compose={composer()}
        onMessage={(message) => messages.push(message)}
        onHaptic={(cue) => haptics.push(cue)}
        onSound={(cue) => sounds.push(cue)}
      />,
    );
    await fireEvent.press(screen.getByTestId('rps-tile-scissors'));
    expect(messages).toHaveLength(0);
    await fireEvent.press(screen.getByTestId('rps-commit'));
    expect(messages).toStrictEqual([{ type: 'commit', hash: HASH }]);
    expect(haptics).toStrictEqual(['select', 'commit']);
    expect(sounds).toStrictEqual(['select', 'commit']);
  });

  it('locks the tiles and reads Committed once the seal is in', async () => {
    await renderThemed(
      <RpsPickPanel state={committedWaiting} compose={composer()} onMessage={() => undefined} />,
    );
    expect(screen.getByText('Committed')).toBeOnTheScreen();
    expect(screen.getByTestId('rps-tile-rock').props.accessibilityState.disabled).toBe(true);
  });

  it('shows a refusal rather than swallowing it — a silent failure is a forfeit', async () => {
    const messages: RpsClientMessage[] = [];
    await renderThemed(
      <RpsPickPanel
        state={cycleOpen}
        compose={() => {
          throw new Error('The window has closed.');
        }}
        onMessage={(message) => messages.push(message)}
      />,
    );
    await fireEvent.press(screen.getByTestId('rps-tile-paper'));
    await fireEvent.press(screen.getByTestId('rps-commit'));
    await waitFor(() => expect(screen.getByTestId('rps-send-error')).toBeOnTheScreen());
    expect(screen.getByTestId('rps-send-error').props.accessibilityRole).toBe('alert');
    expect(screen.getByText('The window has closed.')).toBeOnTheScreen();
    expect(messages).toHaveLength(0);
  });

  it('offers Reveal while my seal is unopened', async () => {
    const messages: RpsClientMessage[] = [];
    await renderThemed(
      <RpsPickPanel
        state={revealPending}
        compose={composer()}
        onMessage={(message) => messages.push(message)}
      />,
    );
    await fireEvent.press(screen.getByTestId('rps-reveal'));
    expect(messages).toStrictEqual([{ type: 'reveal', pick: 'rock', nonce: NONCE }]);
  });

  it('shows only a caption once my seal is opened', async () => {
    await renderThemed(
      <RpsPickPanel state={revealed} compose={composer()} onMessage={() => undefined} />,
    );
    expect(screen.queryByTestId('rps-reveal')).toBeNull();
    expect(screen.getByText('waiting for the room to verify both seals')).toBeOnTheScreen();
  });

  it('relays an emote by id, from the row the caller offered', async () => {
    const messages: RpsClientMessage[] = [];
    await renderThemed(
      <RpsPickPanel
        state={cycleOpen}
        compose={composer()}
        onMessage={(message) => messages.push(message)}
        emotes={[{ id: 'wave', label: 'Wave' }]}
      />,
    );
    await fireEvent.press(screen.getByTestId('rps-emote-wave'));
    expect(messages).toStrictEqual([{ type: 'emote', emote: 'wave' }]);
  });
});

describe('the pick tiles are characters (TASK-155, PRD §12 q1251)', () => {
  const HIDDEN = { includeHiddenElements: true };
  /** `<kind>-<mood>-<act>` for a tile's character. */
  const state = (hand: string, mood: string, act: string) =>
    screen.queryByTestId(`rps-tile-${hand}-character-${hand}-${mood}-${act}`, HIDDEN);

  it('draws three smiling characters at rest, and no burst', async () => {
    await renderThemed(
      <RpsPickPanel state={cycleOpen} compose={composer()} onMessage={() => undefined} />,
    );
    for (const hand of ['rock', 'paper', 'scissors']) {
      expect(state(hand, 'idle', 'rest')).not.toBeNull();
    }
    expect(screen.queryByTestId('rps-tile-paper-burst', HIDDEN)).toBeNull();
  });

  it('pops and bursts the chosen one while the other two doze off', async () => {
    await renderThemed(
      <RpsPickPanel state={cycleOpen} compose={composer()} onMessage={() => undefined} />,
    );
    await fireEvent.press(screen.getByTestId('rps-tile-paper'));
    expect(state('paper', 'happy', 'pop')).not.toBeNull();
    expect(state('rock', 'asleep', 'doze')).not.toBeNull();
    expect(state('scissors', 'asleep', 'doze')).not.toBeNull();
    expect(screen.queryByTestId('rps-tile-paper-burst', HIDDEN)).not.toBeNull();
    expect(screen.queryByTestId('rps-tile-rock-burst', HIDDEN)).toBeNull();
  });

  it('finds a palette colour for every step the shared glove is painted with (TASK-297)', () => {
    const { palette } = makeTheme('dark');
    for (const skin of Object.values(RPS_SKIN_STEPS)) {
      for (const name of Object.values(skin)) {
        expect(palette).toHaveProperty(name.replace('-', ''), expect.stringMatching(/^#/u));
      }
    }
  });

  it('hops and laughs while pressed', async () => {
    await renderThemed(
      <RpsPickPanel state={cycleOpen} compose={composer()} onMessage={() => undefined} />,
    );
    await fireEvent(screen.getByTestId('rps-tile-scissors'), 'pressIn');
    expect(state('scissors', 'happy', 'hop')).not.toBeNull();
  });
});
