import {
  RPS_PHASES,
  RpsViewStateSchema,
  type RpsClientMessage,
  type RpsPhase,
  type RpsViewState,
} from '@jeiger/contracts';
import { render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import {
  RPS_FIXTURES,
  RPS_FIXTURE_PHASES,
  RPS_NOW,
  cancelled,
  challengeSent,
  committedWaiting,
  cycleClosing,
  cycleDoubleNoPick,
  cycleForfeit,
  cycleOpen,
  cycleResult,
  expired,
  fiftyFiftyFallback,
  matchLost,
  matchWon,
  opponentReconnecting,
  outageGrace,
  revealPending,
  revealed,
  waitingForOpponent,
} from '../src/fixtures/rps.js';
import { ArenaFloor } from '../src/game/arena-floor.js';
import { MechGlyph } from '../src/game/mech-glyph.js';
import { RpsBurst, RpsCharacter } from '../src/game/rps-character.js';
import { RpsArena2D } from '../src/game/rps-arena-2d.js';
import { RpsChallengeCard } from '../src/game/rps-challenge-card.js';
import { RpsFallbackNotice } from '../src/game/rps-fallback-notice.js';
import { RpsHistoryRow } from '../src/game/rps-history-row.js';
import { RpsHud } from '../src/game/rps-hud.js';
import { RpsResultSheet } from '../src/game/rps-result-sheet.js';
import { RpsVictoryBurst } from '../src/game/rps-victory-burst.js';
import { BOUT_CLINCH_S, BOUT_S, RPS_BOUT, RPS_MOVES } from '../src/game/rps-bout.js';
import { RIG_THROW_S, RpsRig, stepRigs } from '../src/game/rps-rig.js';
import type { RpsMessageComposer } from '../src/game/messages.js';

/**
 * The RPS game layer (PDD §9, feature map §13) — the web half.
 *
 * `packages/ui-native/test/rps-game.test.tsx` asserts the same behaviour on
 * iOS and Android, from the native copy of the same fixture set. What both
 * suites are mostly asserting is that a component *reports* rather than
 * *decides*: the outcome comes from `lastCycleResult`, the percentages from
 * `finalResult`, the deadline from `closesAt`.
 */

const CYCLE_SECONDS = 30 * 60;
const HASH = '0'.repeat(64);
const NONCE = 'a'.repeat(32);

const compose: RpsMessageComposer = (intent) => {
  switch (intent.kind) {
    case 'commit':
      return { type: 'commit', hash: HASH };
    case 'reveal':
      return { type: 'reveal', pick: 'rock', nonce: NONCE };
    case 'emote':
      return { type: 'emote', emote: intent.emote };
  }
};

function arena(state: RpsViewState, onMessage: (message: RpsClientMessage) => void = () => {}) {
  return (
    <RpsArena2D
      state={state}
      compose={compose}
      onMessage={onMessage}
      cycleSeconds={CYCLE_SECONDS}
      now={RPS_NOW}
    />
  );
}

/** How many blows a side of the bout lands, or throws and sees ducked. */
const count = (by: 'first' | 'second', ducked: boolean) =>
  RPS_BOUT.filter((blow) => blow.by === by && (blow.ducked ?? false) === ducked).length;

/** One character boxing, and what its front foot and its eyes are doing. */
const fighter = (first: boolean) => {
  const { container } = render(<RpsCharacter kind="rock" />);
  const svg = container.querySelector<SVGSVGElement>('[data-slot="rps-character"]');
  if (svg === null) throw new Error('no character');
  const rig = new RpsRig(svg, 'rock', { first });
  rig.set('fight', 'idle', 'rock');
  const lean = () =>
    Number(
      /rotate\((-?[\d.]+)\)/u.exec(
        svg.querySelectorAll('[data-part="shoe"]')[1]?.getAttribute('transform') ?? '',
      )?.[1],
    );
  const crosses = () => Number(svg.querySelector('[data-part="eyes-x"]')?.getAttribute('opacity'));
  return { rig, lean, crosses };
};

describe('the fixture set is the inventory', () => {
  it('covers every phase of the state machine', () => {
    const covered = new Set<RpsPhase>(RPS_FIXTURE_PHASES);
    expect(RPS_PHASES.filter((phase) => !covered.has(phase))).toStrictEqual([]);
  });

  it('every fixture parses against RpsViewStateSchema', () => {
    for (const [name, state] of Object.entries(RPS_FIXTURES)) {
      const result = RpsViewStateSchema.safeParse(state);
      expect(result.success, `${name}: ${result.error?.message ?? ''}`).toBe(true);
    }
  });

  it('covers each way a cycle can be decided', () => {
    const reasons = new Set(
      Object.values(RPS_FIXTURES)
        .map((state) => state.lastCycleResult?.reason)
        .filter(Boolean),
    );
    expect([...reasons].toSorted()).toStrictEqual(['double_no_pick', 'forfeit', 'played']);
  });

  it('covers a running grace clock and an applied fallback separately', () => {
    // `closesAt` is what separates "paused, will resume" from "settled without
    // the game" (PDD §9.2), so both have to be renderable.
    const fallbacks = Object.values(RPS_FIXTURES).filter((state) => state.phase === 'fallback');
    expect(fallbacks.some((state) => state.closesAt !== null)).toBe(true);
    expect(fallbacks.some((state) => state.closesAt === null)).toBe(true);
  });
});

describe('MechGlyph', () => {
  it('draws all three signals and hides them from a reader', () => {
    // Decoration: the outcome is always stated in words beside it (WCAG 1.4.1).
    const { container } = render(
      <>
        <MechGlyph kind="rock" />
        <MechGlyph kind="paper" />
        <MechGlyph kind="scissors" />
      </>,
    );
    const glyphs = container.querySelectorAll('[data-slot="mech-glyph"]');
    expect(glyphs).toHaveLength(3);
    for (const glyph of glyphs) expect(glyph).toHaveAttribute('aria-hidden', 'true');
  });
});

describe('RpsCharacter (TASK-154)', () => {
  it('draws each signal with every part its moods swap between', () => {
    for (const kind of ['rock', 'paper', 'scissors'] as const) {
      const { container, unmount } = render(<RpsCharacter kind={kind} />);
      const svg = container.querySelector('[data-slot="rps-character"]');
      expect(svg).toHaveAttribute('data-kind', kind);
      expect(svg).toHaveAttribute('data-mood', 'idle');
      expect(svg).toHaveAttribute('aria-hidden', 'true');
      for (const part of [
        'body',
        'eyes-open',
        'eyes-shut',
        'eyes-x',
        'mouth-smile',
        'mouth-open',
        'mouth-sad',
        'mouth-o',
        'shades',
        'stars',
        'snore',
        'finger',
        'thumb',
      ]) {
        expect(svg?.querySelector(`[data-part="${part}"]`), `${kind} ${part}`).not.toBeNull();
      }
      unmount();
    }
  });

  it('carries its mood and stillness as attributes, and draws the face of its mood', () => {
    const { container } = render(<RpsCharacter kind="paper" mood="dizzy" still size={40} />);
    const svg = container.querySelector('[data-slot="rps-character"]');
    expect(svg).toHaveAttribute('data-mood', 'dizzy');
    expect(svg).toHaveAttribute('data-still');
    expect(svg).toHaveAttribute('width', '40');
    expect(svg?.querySelector('[data-part="eyes-x"]')).toHaveAttribute('opacity', '1');
    expect(svg?.querySelector('[data-part="eyes-open"]')).toHaveAttribute('opacity', '0');
  });

  it('is moved by its rig from one sign and face to another, by springs', () => {
    const { container } = render(<RpsCharacter kind="rock" />);
    const svg = container.querySelector<SVGSVGElement>('[data-slot="rps-character"]');
    if (svg === null) throw new Error('no character');
    const rig = new RpsRig(svg, 'rock');
    rig.step(1 / 60);
    expect(rig.quiet).toBe(true);
    const before = svg.querySelector('[data-part="finger"]')?.outerHTML;
    const resting = rig.scale;

    rig.size = 2;
    rig.set('swell', 'happy', 'paper');
    expect(rig.quiet).toBe(false);
    for (let i = 0; i < 180; i += 1) stepRigs([rig], 1 / 60);
    expect(rig.scale).toBeGreaterThan(resting * 1.7);
    expect(svg.querySelector('[data-part="finger"]')?.outerHTML).not.toBe(before);
  });

  it('boxes for five to ten seconds, and never gives the result away', () => {
    expect(BOUT_S).toBeGreaterThanOrEqual(5);
    expect(BOUT_S).toBeLessThanOrEqual(10);
    expect(count('first', false)).toBe(count('second', false));
    expect(count('first', true)).toBe(count('second', true));
    for (const { at, move } of RPS_BOUT) {
      expect(at + RPS_MOVES[move].lands).toBeLessThan(BOUT_CLINCH_S);
    }
  });

  it('throws its kick, and sees crosses when a hard one lands', () => {
    const [leads, answers] = [fighter(true), fighter(false)];
    const kick = RPS_BOUT.find((blow) => blow.move === 'kick' && blow.by === 'first');
    if (kick === undefined) throw new Error('nobody kicks');
    const lands = RIG_THROW_S + kick.at + RPS_MOVES.kick.lands;
    const until = (seconds: number) => {
      for (let i = 0; i < Math.round(seconds * 90); i += 1) {
        stepRigs([leads.rig, answers.rig], 1 / 90);
      }
    };
    until(lands + 0.05);
    // Sole first: the kicking shoe is turned most of the way over.
    expect(leads.lean()).toBeLessThan(-50);
    expect(Math.abs(answers.lean())).toBeLessThan(30);
    until(0.15);
    expect(answers.crosses()).toBeGreaterThan(0.8);
    expect(leads.crosses()).toBeLessThan(0.2);
  });

  it('bursts fourteen bits and a starburst, hidden from a reader', () => {
    const { container } = render(<RpsBurst />);
    const burst = container.querySelector('[data-slot="rps-burst"]');
    expect(burst).toHaveAttribute('aria-hidden', 'true');
    expect(burst?.querySelectorAll('i')).toHaveLength(14);
    expect(burst?.querySelector('[data-part="pow"]')).not.toBeNull();
  });
});

describe('ArenaFloor', () => {
  it('is decoration and takes no clicks', () => {
    const { container } = render(<ArenaFloor />);
    const floor = container.querySelector('[data-slot="arena-floor"]');
    expect(floor).toHaveAttribute('aria-hidden', 'true');
    expect(floor).toHaveClass('pointer-events-none');
  });
});

describe('RpsHud', () => {
  it('reads the score, the cycle and bestOf off the view-state', () => {
    render(<RpsHud state={cycleOpen} />);
    expect(screen.getByText('1 – 0')).toBeInTheDocument();
    expect(screen.getByText('best of 3 · cycle 2')).toBeInTheDocument();
  });

  it('never assumes best of three', () => {
    // `rps.best_of` is a config row (PDD §21).
    render(<RpsHud state={{ ...cycleOpen, bestOf: 5 }} />);
    expect(screen.getByText('best of 5 · cycle 2')).toBeInTheDocument();
  });

  it('drops the cycle counter before the first cycle opens', () => {
    render(<RpsHud state={waitingForOpponent} />);
    expect(screen.getByText('best of 3')).toBeInTheDocument();
  });

  it('says the connection state in words, not only in colour', () => {
    const { unmount } = render(<RpsHud state={cycleOpen} />);
    expect(screen.getByText('connected')).toBeInTheDocument();
    unmount();

    render(<RpsHud state={opponentReconnecting} />);
    expect(screen.getByText('reconnecting')).toBeInTheDocument();
  });

  it('distinguishes a committed pick from a revealed one', () => {
    // The reveal is what the server verifies against the hash (PDD §9.2).
    const { unmount } = render(<RpsHud state={committedWaiting} />);
    expect(screen.getAllByText('committed')).toHaveLength(2);
    unmount();

    render(<RpsHud state={revealed} />);
    expect(screen.getByText('revealed')).toBeInTheDocument();
  });

  it('draws an equipped badge as a glyph and names it for a reader (P102c)', () => {
    const state = {
      ...cycleOpen,
      opponent: { ...cycleOpen.opponent, badge: { glyph: '👑', label: 'Crown' } },
    };
    expect(RpsViewStateSchema.safeParse(state).success).toBe(true);
    const { container } = render(<RpsHud state={state} />);
    const badges = container.querySelectorAll('[data-slot="rps-badge"]');
    expect(badges).toHaveLength(1);
    expect(badges[0]).toHaveTextContent('👑');
    expect(screen.getByText(', badge: Crown')).toHaveClass('sr-only');
  });

  it('lets clicks through, so it can sit over a canvas', () => {
    // P62 stacks the GL canvas then the HUD; without this the overlay would
    // swallow every click on a 3D hand.
    const { container } = render(<RpsHud state={cycleOpen} />);
    expect(container.querySelector('[data-slot="rps-hud"]')).toHaveClass('pointer-events-none');
  });

  it('renders the reminder offsets it is given rather than a hard-coded T-10 · T-1', () => {
    render(<RpsHud state={cycleOpen} reminders={[15, 2]} />);
    expect(screen.getByText('T-15 · T-2')).toBeInTheDocument();
    expect(
      screen.getByText('Reminders before the window closes: 15 minutes, 2 minutes.'),
    ).toBeInTheDocument();
  });

  it('leaves the reminder strip off when none are supplied', () => {
    render(<RpsHud state={cycleOpen} />);
    expect(screen.queryByText(/^T-/)).toBeNull();
  });
});

describe('RpsArena2D — the pick window (RPS-3)', () => {
  it('offers the three signals as one radio group', () => {
    // One choice among three is a radio group, so the browser supplies the
    // arrow-key roving focus rather than this package reimplementing it.
    render(arena(cycleOpen));
    const group = screen.getByRole('group', { name: 'Pick your signal' });
    expect(group.tagName).toBe('FIELDSET');
    expect(screen.getAllByRole('radio')).toHaveLength(3);
  });

  it('picks with the keyboard: tab to the group, space to select', async () => {
    const user = userEvent.setup();
    const messages: RpsClientMessage[] = [];
    render(arena(cycleOpen, (message) => messages.push(message)));

    await user.tab();
    expect(screen.getByRole('radio', { name: 'Pick rock' })).toHaveFocus();

    await user.keyboard(' ');
    expect(screen.getByRole('radio', { name: 'Pick rock' })).toBeChecked();
    // Selecting is local intent — nothing has left the component yet.
    expect(messages).toHaveLength(0);

    await user.tab();
    await user.keyboard('{Enter}');
    expect(messages).toStrictEqual([{ type: 'commit', hash: HASH }]);
  });

  it('emits a commit only once a signal is chosen', async () => {
    const user = userEvent.setup();
    const messages: RpsClientMessage[] = [];
    render(arena(cycleOpen, (message) => messages.push(message)));

    expect(screen.getByRole('button', { name: 'Pick a signal' })).toBeDisabled();
    await user.click(screen.getByRole('radio', { name: 'Pick paper' }));
    await user.click(screen.getByRole('button', { name: /Commit paper/ }));
    expect(messages).toStrictEqual([{ type: 'commit', hash: HASH }]);
  });

  it('commits once when the button is double-clicked mid-flight', async () => {
    // Sealing is asynchronous, and two commits would carry two nonces — only
    // one of which can be revealed against the hash the server kept.
    const user = userEvent.setup();
    const asked = vi.fn(() => new Promise<RpsClientMessage>(() => {}));
    const messages: RpsClientMessage[] = [];
    render(
      <RpsArena2D
        state={cycleOpen}
        compose={asked}
        onMessage={(message) => messages.push(message)}
        cycleSeconds={CYCLE_SECONDS}
        now={RPS_NOW}
      />,
    );

    await user.click(screen.getByRole('radio', { name: 'Pick rock' }));
    const button = screen.getByRole('button', { name: /Commit rock/ });
    await user.click(button);
    await user.click(button);
    expect(asked).toHaveBeenCalledTimes(1);
    expect(messages).toHaveLength(0);
  });

  it('counts down to the server deadline, not from a local start', () => {
    // `cycleClosing` closes sixty seconds after RPS_NOW.
    render(arena(cycleClosing));
    // The caption is a verb phrase, so the announcement is its own sentence
    // rather than "remaining in the to commit".
    expect(screen.getByRole('timer')).toHaveAccessibleName('01:00 left to commit your pick');
  });

  it('starts no timer of its own', () => {
    // A design-system component owning an interval would tick in a background
    // tab and in every unmounted test.
    const interval = vi.spyOn(globalThis, 'setInterval');
    render(arena(cycleOpen));
    expect(interval).not.toHaveBeenCalled();
    interval.mockRestore();
  });

  it('offers sound and haptics as hooks, and fires neither itself', async () => {
    const user = userEvent.setup();
    const heard: string[] = [];
    render(
      <RpsArena2D
        state={cycleOpen}
        compose={compose}
        onMessage={() => {}}
        cycleSeconds={CYCLE_SECONDS}
        now={RPS_NOW}
        onSound={(kind) => heard.push(kind)}
      />,
    );
    await user.click(screen.getByRole('radio', { name: 'Pick rock' }));
    expect(heard).toStrictEqual(['select']);
  });
});

describe('RpsArena2D — the reveal (RPS-6)', () => {
  it('keeps both hands sealed until the room says otherwise', () => {
    render(arena(revealPending));
    expect(screen.getAllByLabelText('Opponent pick, hidden')).toHaveLength(2);
  });

  it('emits a reveal message and nothing else', async () => {
    const user = userEvent.setup();
    const messages: RpsClientMessage[] = [];
    render(arena(revealPending, (message) => messages.push(message)));
    await user.click(screen.getByRole('button', { name: /Reveal mine/ }));
    expect(messages).toStrictEqual([{ type: 'reveal', pick: 'rock', nonce: NONCE }]);
  });

  it('shows the opponent hand only once the result carries it', () => {
    render(arena(revealed));
    expect(screen.getByText('Ravi Menon · scissors')).toBeInTheDocument();
    expect(screen.getByText('you · paper')).toBeInTheDocument();
  });

  it('emits an emote only when a catalogue is supplied', async () => {
    const user = userEvent.setup();
    const messages: RpsClientMessage[] = [];
    render(
      <RpsArena2D
        state={cycleOpen}
        compose={compose}
        onMessage={(message) => messages.push(message)}
        cycleSeconds={CYCLE_SECONDS}
        now={RPS_NOW}
        emotes={[{ id: 'gg', label: 'gg' }]}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Send gg' }));
    expect(messages).toStrictEqual([{ type: 'emote', emote: 'gg' }]);
  });
});

describe('RpsArena2D — the waiting room (RPS-2)', () => {
  it('names the opponent and says what happens next', () => {
    render(arena(waitingForOpponent));
    expect(
      screen.getByRole('heading', { name: 'Ravi Menon accepted the challenge.' }),
    ).toBeInTheDocument();
  });
});

describe('RpsChallengeCard', () => {
  it('says how much of the invitation window is left', () => {
    render(<RpsChallengeCard state={challengeSent} now={RPS_NOW} />);
    expect(screen.getByText('Challenge sent · 64h left')).toBeInTheDocument();
  });

  it('says a closed window is closed rather than counting past it', () => {
    render(<RpsChallengeCard state={challengeSent} now={Date.parse('2026-09-22T00:00:00.000Z')} />);
    expect(screen.getByText('Challenge sent · closed')).toBeInTheDocument();
  });

  it('has one accessible name per row, for every phase', () => {
    for (const [name, state] of Object.entries(RPS_FIXTURES)) {
      const { unmount } = render(<RpsChallengeCard state={state} now={RPS_NOW} />);
      const row = screen.getByRole('article');
      expect(row.getAttribute('aria-label'), name).toMatch(/^Ravi Menon\..*\.$/u);
      unmount();
    }
  });

  it('shows the stake formatted from integer minor units', () => {
    render(<RpsChallengeCard state={cycleOpen} now={RPS_NOW} />);
    expect(screen.getByText('$72.00')).toBeInTheDocument();
  });
});

describe('RpsResultSheet — a cycle', () => {
  it('names the winning hand from the outcome the server sent', () => {
    render(<RpsResultSheet state={cycleResult} open />);
    expect(screen.getByRole('heading', { name: 'Scissors cut paper.' })).toBeInTheDocument();
    expect(screen.getByText('cycle to them')).toBeInTheDocument();
  });

  it('says who did not pick when a cycle was forfeited', () => {
    render(<RpsResultSheet state={cycleForfeit} open />);
    expect(
      screen.getByRole('heading', { name: 'Ravi Menon did not pick. Cycle to you.' }),
    ).toBeInTheDocument();
  });

  it('says nobody committed when neither did', () => {
    render(<RpsResultSheet state={cycleDoubleNoPick} open />);
    expect(screen.getByRole('heading', { name: 'Nobody committed.' })).toBeInTheDocument();
  });

  it('shows no commentary at all on a cycle with no line, which is every cycle today', () => {
    // `rps_trash_talk` ships off and no prompt is registered on a fresh
    // deployment, so the absent case is the one almost every reader sees.
    // Queried off the document, not the render container: the sheet is a Radix
    // dialog and lives in a portal, so a container query would pass whatever
    // the component did.
    render(<RpsResultSheet state={cycleResult} open />);
    expect(document.body.querySelector('[data-slot="rps-banter"]')).toBeNull();
  });

  it('renders the bot’s line labelled as commentary, never as the opponent’s words', () => {
    // PRD §12 q340: the room relays emote *ids* so it is not an unmoderated
    // chat channel. A sentence under Ravi's name would undo that, so the line
    // is attributed to the commentator and shown identically to both seats.
    const withLine: RpsViewState = {
      ...cycleResult,
      lastCycleResult: { ...cycleResult.lastCycleResult!, banter: 'Paper again? Brave.' },
    };
    render(<RpsResultSheet state={withLine} open />);

    const slot = document.body.querySelector('[data-slot="rps-banter"]');
    expect(slot).not.toBeNull();
    expect(slot?.textContent).toBe('commentary Paper again? Brave.');
    expect(screen.getByText('Paper again? Brave.')).toBeInTheDocument();
  });
});

describe('RpsResultSheet — the match (RPS-5)', () => {
  it('says who lost, from either side', () => {
    const { unmount } = render(<RpsResultSheet state={matchWon} open />);
    expect(screen.getByRole('heading', { name: 'Ravi Menon lost the match.' })).toBeInTheDocument();
    unmount();

    render(<RpsResultSheet state={matchLost} open />);
    expect(screen.getByRole('heading', { name: 'You lost the match.' })).toBeInTheDocument();
  });

  it('reads the percentages off finalResult rather than deriving them from the outcome', () => {
    const bespoke: RpsViewState = {
      ...matchWon,
      finalResult: { outcome: 'win', myPercent: 25, opponentPercent: 75 },
    };
    render(<RpsResultSheet state={bespoke} open />);
    expect(screen.getByLabelText('You: $18.00 · 25%')).toBeInTheDocument();
    expect(screen.getByLabelText('Ravi Menon: $54.00 · 75%')).toBeInTheDocument();
  });

  it('offers the Share Date hook as a slot', () => {
    render(
      <RpsResultSheet state={matchWon} open shareSlot={<button type="button">Share</button>} />,
    );
    expect(screen.getByRole('button', { name: 'Share' })).toBeInTheDocument();
  });

  it('is a modal dialog, so it traps focus like every other JEIGER sheet', () => {
    render(<RpsResultSheet state={matchWon} open />);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });
});

describe('RpsFallbackNotice', () => {
  it('says play is paused while the grace clock is running', () => {
    render(<RpsFallbackNotice state={outageGrace} now={RPS_NOW} />);
    expect(
      screen.getByRole('heading', { name: 'Play is paused for up to 60 minutes.' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('timer')).toBeInTheDocument();
  });

  it('takes the grace length rather than assuming sixty minutes', () => {
    render(<RpsFallbackNotice state={outageGrace} graceMinutes={30} now={RPS_NOW} />);
    expect(
      screen.getByRole('heading', { name: 'Play is paused for up to 30 minutes.' }),
    ).toBeInTheDocument();
  });

  it('says the cost was split once the grace expired', () => {
    // PDD §9.2 — the fallback exists so event confirmation never blocks.
    render(<RpsFallbackNotice state={fiftyFiftyFallback} now={RPS_NOW} />);
    expect(
      screen.getByRole('heading', { name: 'We suggest a fifty-fifty split.' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('timer')).toBeNull();
  });

  it('distinguishes a cancelled match from an expired challenge', () => {
    const { unmount } = render(<RpsFallbackNotice state={cancelled} now={RPS_NOW} />);
    expect(screen.getByRole('heading', { name: 'The match was cancelled.' })).toBeInTheDocument();
    unmount();

    render(<RpsFallbackNotice state={expired} now={RPS_NOW} />);
    expect(screen.getByRole('heading', { name: 'The challenge expired.' })).toBeInTheDocument();
  });
});

describe('RpsHistoryRow (RPS-7)', () => {
  it('signs the money from the outcome, not from the score', () => {
    const { unmount } = render(<RpsHistoryRow state={matchWon} when="18 Sep" />);
    expect(screen.getByText('+$72.00')).toBeInTheDocument();
    unmount();

    render(<RpsHistoryRow state={matchLost} when="12 Sep" />);
    expect(screen.getByText('−$72.00')).toBeInTheDocument();
  });

  it('calls a match decided on a forfeit a forfeit', () => {
    const forfeited: RpsViewState = {
      ...matchWon,
      scores: { me: 2, opponent: 0 },
      cycles: [
        { cycleNo: 1, myPick: 'rock', opponentPick: 'scissors', outcome: 'win', reason: 'played' },
        { cycleNo: 2, myPick: 'rock', opponentPick: null, outcome: 'win', reason: 'forfeit' },
      ],
    };
    render(<RpsHistoryRow state={forfeited} />);
    expect(screen.getByText('forfeit')).toBeInTheDocument();
  });

  it('shows a fallback as a split rather than as a win or a loss', () => {
    render(<RpsHistoryRow state={fiftyFiftyFallback} />);
    expect(screen.getByText('split · $72.00')).toBeInTheDocument();
    expect(screen.getByText('fifty-fifty')).toBeInTheDocument();
  });

  it('shows no figure for a cancelled match', () => {
    // An unsigned amount would read as a charge that never happened.
    render(<RpsHistoryRow state={cancelled} />);
    expect(screen.queryByText('+$72.00')).toBeNull();
    expect(screen.queryByText('−$72.00')).toBeNull();
  });

  it('puts the whole row in one accessible name', () => {
    render(<RpsHistoryRow state={matchWon} when="18 Sep" />);
    const row = screen.getByRole('article');
    expect(row).toHaveAccessibleName(/Ravi Menon.*2 to 1.*win/u);
  });
});

describe('RpsVictoryBurst', () => {
  it('draws each of the four animations as decoration that takes no clicks', () => {
    for (const animation of ['confetti', 'fireworks', 'spotlight', 'shockwave'] as const) {
      const { container, unmount } = render(<RpsVictoryBurst animation={animation} />);
      const burst = container.querySelector('[data-slot="rps-victory"]');
      expect(burst).toHaveAttribute('data-animation', animation);
      expect(burst).toHaveAttribute('aria-hidden', 'true');
      expect(burst).toHaveClass('pointer-events-none');
      expect(burst?.childElementCount).toBeGreaterThan(0);
      unmount();
    }
  });

  it('plays nothing under reduced motion (WCAG 2.3.3)', () => {
    const { container } = render(<RpsVictoryBurst animation="confetti" reducedMotion />);
    expect(container).toBeEmptyDOMElement();
  });
});
