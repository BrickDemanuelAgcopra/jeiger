/**
 * `RpsPickPanel` — the controls both arenas share (P62 · TASK-062).
 *
 * The 2D arena's own tests already drive the tiles, Commit and Reveal through
 * the panel. What is asserted here is what the extraction added: the panel
 * stands on its own (a 3D arena composes it over a canvas), and a composer
 * that refuses is shown as an alert rather than swallowed — a commit that
 * silently failed would leave the player believing they had picked.
 */

import type { RpsClientMessage, RpsViewState } from '@jeiger/contracts';
import { render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { RpsPickPanel } from '../src/game/rps-pick-panel.js';
import { RPS_FIXTURES } from '../src/fixtures/rps.js';

const HASH = 'a'.repeat(64);
const cycleOpen = RPS_FIXTURES.cycleOpen;

const refusing = (): RpsClientMessage => {
  throw new Error('The window has closed.');
};

function compose(intent: { kind: string; pick?: string; emote?: string }): RpsClientMessage {
  switch (intent.kind) {
    case 'commit':
      return { type: 'commit', hash: HASH };
    case 'reveal':
      return { type: 'reveal', pick: 'rock', nonce: 'b'.repeat(64) };
    default:
      return { type: 'emote', emote: intent.emote ?? 'gg' };
  }
}

describe('RpsPickPanel', () => {
  it('is the radio group plus Commit, on its own', async () => {
    const user = userEvent.setup();
    const messages: RpsClientMessage[] = [];
    render(
      <RpsPickPanel state={cycleOpen} compose={compose} onMessage={(m) => messages.push(m)} />,
    );
    expect(screen.getByRole('group', { name: 'Pick your signal' })).toBeInTheDocument();
    expect(screen.getByTestId('rps-tile-scissors')).toBeInTheDocument();

    await user.click(screen.getByRole('radio', { name: 'Pick scissors' }));
    await user.click(screen.getByRole('button', { name: /Commit scissors/ }));
    expect(messages).toStrictEqual([{ type: 'commit', hash: HASH }]);
  });

  it('shows a composer refusal as an alert instead of swallowing it', async () => {
    const user = userEvent.setup();
    render(<RpsPickPanel state={cycleOpen} compose={refusing} onMessage={() => undefined} />);

    await user.click(screen.getByRole('radio', { name: 'Pick rock' }));
    await user.click(screen.getByRole('button', { name: /Commit rock/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The window has closed.');
  });

  it('renders no controls in a phase with nothing to do', () => {
    const waiting: RpsViewState = RPS_FIXTURES.waitingForOpponent;
    const { container } = render(
      <RpsPickPanel state={waiting} compose={compose} onMessage={() => undefined} />,
    );
    expect(container.querySelectorAll('button')).toHaveLength(0);
    expect(screen.queryByRole('radio')).toBeNull();
  });
});

/** The character a pick tile draws (TASK-154). */
const character = (hand: string) =>
  screen.getByTestId(`rps-tile-${hand}`).querySelector('[data-slot="rps-character"]');
const burstIn = (hand: string) =>
  screen.getByTestId(`rps-tile-${hand}`).querySelector('[data-slot="rps-burst"]');

describe('pick tile characters (TASK-154, PRD §12 q1251)', () => {
  it('builds the three tiles in one after another, each a pickable character', () => {
    render(<RpsPickPanel state={cycleOpen} compose={compose} onMessage={() => undefined} />);
    for (const [order, hand] of ['rock', 'paper', 'scissors'].entries()) {
      const tile = screen.getByTestId(`rps-tile-${hand}`);
      expect(tile.style.getPropertyValue('--jg-order')).toBe(String(order));
      expect(tile).toHaveAttribute('data-pickable');
      expect(tile.querySelector('.animate-tile-build')).not.toBeNull();
      expect(character(hand)).toHaveAttribute('data-kind', hand);
      expect(character(hand)).toHaveAttribute('data-mood', 'idle');
      expect(character(hand)).toHaveAttribute('aria-hidden', 'true');
    }
  });

  it('makes the chosen one laugh and burst, and only that one', async () => {
    const user = userEvent.setup();
    render(<RpsPickPanel state={cycleOpen} compose={compose} onMessage={() => undefined} />);
    expect(burstIn('paper')).toBeNull();

    await user.click(screen.getByRole('radio', { name: 'Pick paper' }));
    expect(character('paper')).toHaveAttribute('data-mood', 'happy');
    expect(burstIn('paper')).not.toBeNull();
    expect(burstIn('rock')).toBeNull();
    // The two passed over doze off (q1502).
    expect(character('rock')).toHaveAttribute('data-mood', 'asleep');

    await user.click(screen.getByRole('radio', { name: 'Pick scissors' }));
    expect(burstIn('paper')).toBeNull();
    expect(burstIn('scissors')).not.toBeNull();
  });

  it('keeps the chosen one happy once the pick is committed, the others dozing', async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <RpsPickPanel state={cycleOpen} compose={compose} onMessage={() => undefined} />,
    );
    await user.click(screen.getByRole('radio', { name: 'Pick rock' }));
    // The lock is the room's answer, not the click's.
    rerender(
      <RpsPickPanel
        state={RPS_FIXTURES.committedWaiting}
        compose={compose}
        onMessage={() => undefined}
      />,
    );
    expect(screen.getByRole('button', { name: 'Committed' })).toBeInTheDocument();
    expect(character('rock')).toHaveAttribute('data-mood', 'happy');
    expect(character('scissors')).toHaveAttribute('data-mood', 'asleep');
    expect(burstIn('scissors')).toBeNull();
  });
});
