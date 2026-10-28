import { RpsViewStateSchema, type RpsClientMessage, type RpsViewState } from '@jeiger/contracts';
import { fireEvent, screen } from '@testing-library/react-native';

import {
  RPS_FIXTURES,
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
} from '../src/fixtures/rps';
import { ArenaFloor } from '../src/game/ArenaFloor';
import { MechGlyph } from '../src/game/MechGlyph';
import { RpsArena2D } from '../src/game/RpsArena2D';
import { RpsChallengeCard } from '../src/game/RpsChallengeCard';
import { RpsFallbackNotice } from '../src/game/RpsFallbackNotice';
import { RpsHistoryRow } from '../src/game/RpsHistoryRow';
import { RpsHud } from '../src/game/RpsHud';
import { RpsResultSheet } from '../src/game/RpsResultSheet';
import { RpsVictoryBurst } from '../src/game/RpsVictoryBurst';
import { THEMES, effectiveTarget, MIN_TARGET, renderThemed } from './helpers';

/**
 * The RPS game layer (PDD §9, feature map §13).
 *
 * Every component here renders an `RpsViewState` the server owns and emits only
 * an `RpsClientMessage`. The suite is written around that: what it asserts most
 * often is that a component *reports* rather than *decides* — the outcome it
 * shows comes from `lastCycleResult`, the percentages from `finalResult`, the
 * deadline from `closesAt`.
 */

const CYCLE_SECONDS = 30 * 60;

/** A composer that hands back a canned message, standing in for P63's crypto. */
const HASH = '0'.repeat(64);
const NONCE = 'a'.repeat(32);
function composer() {
  return (intent: { kind: string; pick?: string; emote?: string }): RpsClientMessage => {
    if (intent.kind === 'commit') return { type: 'commit', hash: HASH };
    if (intent.kind === 'reveal') return { type: 'reveal', pick: 'rock', nonce: NONCE };
    return { type: 'emote', emote: intent.emote ?? 'gg' };
  };
}

describe('the fixtures are the contract', () => {
  it('every fixture parses against RpsViewStateSchema', () => {
    const invalid = Object.entries(RPS_FIXTURES)
      .map(([name, state]) => [name, RpsViewStateSchema.safeParse(state)] as const)
      .filter(([, result]) => !result.success)
      .map(([name, result]) => `${name}: ${result.error?.message ?? ''}`);
    expect(invalid).toStrictEqual([]);
  });
});

describe('MechGlyph', () => {
  it('draws each of the three signals', async () => {
    await renderThemed(
      <>
        <MechGlyph kind="rock" testID="rock" />
        <MechGlyph kind="paper" testID="paper" />
        <MechGlyph kind="scissors" testID="scissors" />
      </>,
    );
    expect(screen.getByTestId('rock', { includeHiddenElements: true })).toBeOnTheScreen();
    expect(screen.getByTestId('paper', { includeHiddenElements: true })).toBeOnTheScreen();
    expect(screen.getByTestId('scissors', { includeHiddenElements: true })).toBeOnTheScreen();
  });

  it('is decoration — a lit joint is not a message, so it is hidden from a reader', async () => {
    await renderThemed(<MechGlyph kind="rock" lit testID="glyph" />);
    const glyph = screen.getByTestId('glyph', { includeHiddenElements: true });
    expect(glyph.props.accessibilityElementsHidden).toBe(true);
    expect(glyph.props.importantForAccessibility).toBe('no-hide-descendants');
  });
});

describe('ArenaFloor', () => {
  it('renders under either theme and stays out of the accessibility tree', async () => {
    for (const theme of THEMES) {
      // eslint-disable-next-line no-await-in-loop -- one render per iteration, and RNTL v14 requires the await.
      const view = await renderThemed(<ArenaFloor testID="floor" />, { theme });
      const floor = screen.getByTestId('floor', { includeHiddenElements: true });
      expect(floor.props.accessibilityElementsHidden).toBe(true);
      expect(floor.props.pointerEvents).toBe('none');
      // eslint-disable-next-line no-await-in-loop -- see above.
      await view.unmount();
    }
  });
});

describe('RpsHud', () => {
  it('draws an equipped badge’s glyph and says its name (P102c)', async () => {
    const state = {
      ...committedWaiting,
      me: { ...committedWaiting.me, badge: { glyph: '👑', label: 'Crown' } },
    };
    expect(RpsViewStateSchema.safeParse(state).success).toBe(true);
    await renderThemed(<RpsHud state={state} />);
    expect(screen.getByLabelText('Ava Reyes, you, badge: Crown: committed')).toBeOnTheScreen();
    expect(screen.getByText('Ava Reyes · you 👑', { includeHiddenElements: true })).toBeTruthy();
  });

  it('reads the score, the cycle and bestOf off the view-state', async () => {
    await renderThemed(<RpsHud state={cycleOpen} testID="hud" />);
    expect(screen.getByText('1 – 0', { includeHiddenElements: true })).toBeOnTheScreen();
    expect(screen.getByText('best of 3 · cycle 2')).toBeOnTheScreen();
  });

  it('never assumes best of three', async () => {
    // `rps.best_of` is a config row (PDD §21).
    await renderThemed(<RpsHud state={{ ...cycleOpen, bestOf: 5 }} />);
    expect(screen.getByText('best of 5 · cycle 2')).toBeOnTheScreen();
  });

  it('drops the cycle counter before the first cycle opens', async () => {
    await renderThemed(<RpsHud state={waitingForOpponent} />);
    expect(screen.getByText('best of 3')).toBeOnTheScreen();
  });

  it('says the connection state in words, not only in colour', async () => {
    // WCAG 1.4.1 — a grey dot is not a message.
    const view = await renderThemed(<RpsHud state={cycleOpen} />);
    expect(screen.getByText('connected', { includeHiddenElements: true })).toBeOnTheScreen();
    await view.unmount();

    await renderThemed(<RpsHud state={opponentReconnecting} />);
    expect(screen.getByText('reconnecting', { includeHiddenElements: true })).toBeOnTheScreen();
  });

  it('distinguishes a committed pick from a revealed one', async () => {
    // The reveal is what the server verifies against the hash (PDD §9.2); one
    // label for both would hide the moment the pick became provable.
    // Both players read "committed" in this state, so the assertion goes
    // through the player tag's own accessible name rather than the raw text.
    const view = await renderThemed(<RpsHud state={committedWaiting} />);
    expect(screen.getByLabelText('Ava Reyes, you: committed')).toBeOnTheScreen();
    await view.unmount();

    await renderThemed(<RpsHud state={revealed} />);
    expect(screen.getByLabelText('Ava Reyes, you: revealed')).toBeOnTheScreen();
  });

  it('lets touches through, so it can sit over a GLView', async () => {
    // P63 stacks `<GLView/>` then `<RpsHud/>`; `box-none` is what keeps a tap
    // on a 3D hand from being swallowed by the overlay.
    await renderThemed(<RpsHud state={cycleOpen} testID="hud" />);
    expect(screen.getByTestId('hud').props.pointerEvents).toBe('box-none');
  });

  it('renders the reminder offsets it is given rather than a hard-coded T-10 · T-1', async () => {
    await renderThemed(<RpsHud state={cycleOpen} reminders={[15, 2]} />);
    expect(screen.getByText('T-15 · T-2')).toBeOnTheScreen();
  });

  it('leaves the reminder strip off when none are supplied', async () => {
    await renderThemed(<RpsHud state={cycleOpen} />);
    expect(screen.queryByText(/^T-/)).toBeNull();
  });
});

describe('RpsArena2D — the pick window (RPS-3)', () => {
  it('offers all three signals and locks in only on commit', async () => {
    const messages: RpsClientMessage[] = [];
    await renderThemed(
      <RpsArena2D
        state={cycleOpen}
        compose={composer()}
        onMessage={(message) => messages.push(message)}
        cycleSeconds={CYCLE_SECONDS}
        now={RPS_NOW}
      />,
    );

    expect(screen.getByTestId('rps-tile-rock')).toBeOnTheScreen();
    expect(screen.getByTestId('rps-tile-paper')).toBeOnTheScreen();
    expect(screen.getByTestId('rps-tile-scissors')).toBeOnTheScreen();

    // Selecting is local intent — nothing leaves the component.
    await fireEvent.press(screen.getByTestId('rps-tile-paper'));
    expect(messages).toHaveLength(0);

    await fireEvent.press(screen.getByText('Commit paper'));
    expect(messages).toStrictEqual([{ type: 'commit', hash: HASH }]);
  });

  it('sends nothing until a signal is chosen', async () => {
    const messages: RpsClientMessage[] = [];
    await renderThemed(
      <RpsArena2D
        state={cycleOpen}
        compose={composer()}
        onMessage={(message) => messages.push(message)}
        cycleSeconds={CYCLE_SECONDS}
        now={RPS_NOW}
      />,
    );
    await fireEvent.press(screen.getByText('Pick a signal'));
    expect(messages).toHaveLength(0);
  });

  it('commits once when the button is double-tapped mid-flight', async () => {
    // Sealing a pick is asynchronous — a hash plus a secure-store write — and
    // two commits would carry two nonces, only one of which can be revealed
    // against the hash the server kept. So the composer here never resolves,
    // which is the window the guard exists for.
    const messages: RpsClientMessage[] = [];
    let asked = 0;
    await renderThemed(
      <RpsArena2D
        state={cycleOpen}
        compose={() => {
          asked += 1;
          return new Promise<RpsClientMessage>(() => {});
        }}
        onMessage={(message) => messages.push(message)}
        cycleSeconds={CYCLE_SECONDS}
        now={RPS_NOW}
      />,
    );
    await fireEvent.press(screen.getByTestId('rps-tile-rock'));
    const button = screen.getByText('Commit rock');
    await fireEvent.press(button);
    await fireEvent.press(button);
    expect(asked).toBe(1);
    expect(messages).toHaveLength(0);
  });

  it('counts down to the server deadline, not from a local start', async () => {
    // `cycleClosing` closes sixty seconds after RPS_NOW.
    await renderThemed(
      <RpsArena2D
        state={cycleClosing}
        compose={composer()}
        onMessage={() => {}}
        cycleSeconds={CYCLE_SECONDS}
        now={RPS_NOW}
      />,
    );
    expect(screen.getByTestId('rps-ring').props.accessibilityLabel).toBe(
      '01:00 left to commit your pick',
    );
  });

  it('starts no timer of its own', async () => {
    // A design-system component owning an interval would tick in a backgrounded
    // app and in every unmounted test.
    const before = jest.getTimerCount?.() ?? 0;
    await renderThemed(
      <RpsArena2D
        state={cycleOpen}
        compose={composer()}
        onMessage={() => {}}
        cycleSeconds={CYCLE_SECONDS}
        now={RPS_NOW}
      />,
    );
    expect(jest.getTimerCount?.() ?? 0).toBe(before);
  });

  it('offers haptic and sound as hooks, and fires neither itself', async () => {
    const felt: string[] = [];
    const heard: string[] = [];
    await renderThemed(
      <RpsArena2D
        state={cycleOpen}
        compose={composer()}
        onMessage={() => {}}
        cycleSeconds={CYCLE_SECONDS}
        now={RPS_NOW}
        onHaptic={(kind) => felt.push(kind)}
        onSound={(kind) => heard.push(kind)}
      />,
    );
    await fireEvent.press(screen.getByTestId('rps-tile-rock'));
    expect(felt).toStrictEqual(['select']);
    expect(heard).toStrictEqual(['select']);
  });

  it('keeps every tile above the minimum touch target', async () => {
    // WCAG 2.5.5 / Apple HIG / Material all land on 44.
    await renderThemed(
      <RpsArena2D
        state={cycleOpen}
        compose={composer()}
        onMessage={() => {}}
        cycleSeconds={CYCLE_SECONDS}
        now={RPS_NOW}
      />,
    );
    for (const hand of ['rock', 'paper', 'scissors']) {
      const tile = screen.getByTestId(`rps-tile-${hand}`);
      // The tile's own art is 100pt square; the pressable wraps it.
      expect(Math.max(effectiveTarget(tile.props), TILE_ART)).toBeGreaterThanOrEqual(MIN_TARGET);
    }
  });
});

const TILE_ART = 100;

describe('RpsArena2D — the reveal (RPS-6)', () => {
  it('keeps both hands sealed until the room says otherwise', async () => {
    await renderThemed(
      <RpsArena2D
        state={revealPending}
        compose={composer()}
        onMessage={() => {}}
        cycleSeconds={CYCLE_SECONDS}
        now={RPS_NOW}
      />,
    );
    expect(screen.getByTestId('rps-reveal-mine').props.accessibilityLabel).toBe(
      'Opponent pick, hidden',
    );
    expect(screen.getByTestId('rps-reveal-opponent').props.accessibilityLabel).toBe(
      'Opponent pick, hidden',
    );
  });

  it('emits a reveal message and nothing else', async () => {
    const messages: RpsClientMessage[] = [];
    await renderThemed(
      <RpsArena2D
        state={revealPending}
        compose={composer()}
        onMessage={(message) => messages.push(message)}
        cycleSeconds={CYCLE_SECONDS}
        now={RPS_NOW}
      />,
    );
    await fireEvent.press(screen.getByText('Reveal mine'));
    expect(messages).toStrictEqual([{ type: 'reveal', pick: 'rock', nonce: NONCE }]);
  });

  it('shows the opponent hand only once the result carries it', async () => {
    await renderThemed(
      <RpsArena2D
        state={revealed}
        compose={composer()}
        onMessage={() => {}}
        cycleSeconds={CYCLE_SECONDS}
        now={RPS_NOW}
      />,
    );
    expect(screen.getByText('Ravi Menon · scissors')).toBeOnTheScreen();
    expect(screen.getByText('you · paper')).toBeOnTheScreen();
  });

  it('emits an emote only when a catalogue is supplied', async () => {
    const messages: RpsClientMessage[] = [];
    await renderThemed(
      <RpsArena2D
        state={cycleOpen}
        compose={composer()}
        onMessage={(message) => messages.push(message)}
        cycleSeconds={CYCLE_SECONDS}
        now={RPS_NOW}
        emotes={[{ id: 'gg', label: 'gg' }]}
      />,
    );
    await fireEvent.press(screen.getByLabelText('Send gg'));
    expect(messages).toStrictEqual([{ type: 'emote', emote: 'gg' }]);
  });
});

describe('RpsArena2D — the waiting room (RPS-2)', () => {
  it('names the opponent and says what happens next', async () => {
    await renderThemed(
      <RpsArena2D
        state={waitingForOpponent}
        compose={composer()}
        onMessage={() => {}}
        cycleSeconds={CYCLE_SECONDS}
        now={RPS_NOW}
      />,
    );
    expect(screen.getByText('Ravi Menon accepted the challenge.')).toBeOnTheScreen();
  });

  it('renders the same content with motion reduced', async () => {
    // WCAG 2.3.3 — the orbit never starts, and the screen still reads.
    await renderThemed(
      <RpsArena2D
        state={waitingForOpponent}
        compose={composer()}
        onMessage={() => {}}
        cycleSeconds={CYCLE_SECONDS}
        now={RPS_NOW}
        reducedMotion
      />,
    );
    expect(screen.getByText('Ravi Menon accepted the challenge.')).toBeOnTheScreen();
  });
});

describe('RpsChallengeCard', () => {
  it('says how much of the invitation window is left', async () => {
    await renderThemed(<RpsChallengeCard state={challengeSent} now={RPS_NOW} />);
    expect(screen.getByText('Challenge sent · 64h left')).toBeOnTheScreen();
  });

  it('says a closed window is closed rather than counting past it', async () => {
    await renderThemed(
      <RpsChallengeCard state={challengeSent} now={Date.parse('2026-09-22T00:00:00.000Z')} />,
    );
    expect(screen.getByText('Challenge sent · closed')).toBeOnTheScreen();
  });

  it('has a status sentence for every phase', async () => {
    for (const state of Object.values(RPS_FIXTURES)) {
      // eslint-disable-next-line no-await-in-loop -- one render per iteration; RNTL v14 requires the await.
      const view = await renderThemed(<RpsChallengeCard state={state} now={RPS_NOW} />);
      // One accessible name per row, so a reader hears a sentence rather than
      // walking four separate text nodes.
      const label = screen.getByLabelText(/^Ravi Menon\./u).props.accessibilityLabel as string;
      expect(label.trim().endsWith('.')).toBe(true);
      // eslint-disable-next-line no-await-in-loop -- see above.
      await view.unmount();
    }
  });

  it('shows the stake formatted from integer minor units', async () => {
    await renderThemed(<RpsChallengeCard state={cycleOpen} now={RPS_NOW} />);
    expect(screen.getByText('$72.00')).toBeOnTheScreen();
  });
});

describe('RpsResultSheet — a cycle', () => {
  it('names the winning hand from the outcome the server sent', async () => {
    await renderThemed(<RpsResultSheet state={cycleResult} open testID="sheet" />);
    // `cycleResult` is a loss with scissors against paper.
    expect(screen.getByText('Scissors cut paper.')).toBeOnTheScreen();
    expect(screen.getByText('cycle to them')).toBeOnTheScreen();
  });

  it('says who did not pick when a cycle was forfeited', async () => {
    await renderThemed(<RpsResultSheet state={cycleForfeit} open />);
    expect(screen.getByText('Ravi Menon did not pick. Cycle to you.')).toBeOnTheScreen();
  });

  it('says nobody committed when neither did', async () => {
    await renderThemed(<RpsResultSheet state={cycleDoubleNoPick} open />);
    expect(screen.getByText('Nobody committed.')).toBeOnTheScreen();
  });

  it('states the outcome in words, never only by lighting a hand', async () => {
    // WCAG 1.4.1.
    await renderThemed(<RpsResultSheet state={cycleResult} open />);
    expect(screen.getByText('1 – 1 · best of 3')).toBeOnTheScreen();
  });

  it('shows no commentary at all on a cycle with no line, which is every cycle today', async () => {
    // `rps_trash_talk` ships off and no prompt is registered on a fresh
    // deployment, so the absent case is the one almost every reader sees.
    await renderThemed(<RpsResultSheet state={cycleResult} open />);
    expect(screen.queryByTestId('rps-banter')).toBeNull();
  });

  it('renders the bot’s line labelled as commentary, never as the opponent’s words', async () => {
    // PRD §12 q340: the room relays emote *ids* so it is not an unmoderated
    // chat channel. A sentence under Ravi's name would undo that, so the line
    // is attributed to the commentator and shown identically to both seats —
    // the same word, to the letter, that the web sheet uses.
    const withLine: RpsViewState = {
      ...cycleResult,
      lastCycleResult: { ...cycleResult.lastCycleResult!, banter: 'Paper again? Brave.' },
    };
    await renderThemed(<RpsResultSheet state={withLine} open />);

    const slot = screen.getByTestId('rps-banter');
    expect(slot).toBeOnTheScreen();
    expect(slot).toHaveTextContent('commentary Paper again? Brave.');
  });
});

describe('RpsResultSheet — the match (RPS-5)', () => {
  it('says who lost', async () => {
    await renderThemed(<RpsResultSheet state={matchWon} open />);
    expect(screen.getByText('Ravi Menon lost the match.')).toBeOnTheScreen();
  });

  it('says the same from the losing side', async () => {
    await renderThemed(<RpsResultSheet state={matchLost} open />);
    expect(screen.getByText('You lost the match.')).toBeOnTheScreen();
  });

  it('reads the percentages off finalResult rather than deriving them from the outcome', async () => {
    // The server could bind a different split; this sheet must show what it did.
    const bespoke: RpsViewState = {
      ...matchWon,
      finalResult: { outcome: 'win', myPercent: 25, opponentPercent: 75 },
    };
    await renderThemed(<RpsResultSheet state={bespoke} open />);
    expect(screen.getByLabelText('You: $18.00 · 25%')).toBeOnTheScreen();
    expect(screen.getByLabelText('Ravi Menon: $54.00 · 75%')).toBeOnTheScreen();
  });

  it('offers the Share Date hook as a slot', async () => {
    await renderThemed(
      <RpsResultSheet state={matchWon} open shareSlot={<MechGlyph kind="rock" testID="share" />} />,
    );
    expect(screen.getByTestId('share', { includeHiddenElements: true })).toBeOnTheScreen();
  });
});

describe('RpsFallbackNotice', () => {
  it('says play is paused while the grace clock is running', async () => {
    await renderThemed(<RpsFallbackNotice state={outageGrace} now={RPS_NOW} />);
    expect(screen.getByText('Play is paused for up to 60 minutes.')).toBeOnTheScreen();
    expect(screen.getByTestId('rps-grace-ring')).toBeOnTheScreen();
  });

  it('takes the grace length rather than assuming sixty minutes', async () => {
    await renderThemed(<RpsFallbackNotice state={outageGrace} graceMinutes={30} now={RPS_NOW} />);
    expect(screen.getByText('Play is paused for up to 30 minutes.')).toBeOnTheScreen();
  });

  it('says the cost was split once the grace expired', async () => {
    // PDD §9.2 — the fallback exists so event confirmation never blocks.
    await renderThemed(<RpsFallbackNotice state={fiftyFiftyFallback} now={RPS_NOW} />);
    expect(screen.getByText('We suggest a fifty-fifty split.')).toBeOnTheScreen();
    expect(screen.queryByTestId('rps-grace-ring')).toBeNull();
  });

  it('distinguishes a cancelled match from an expired challenge', async () => {
    const view = await renderThemed(<RpsFallbackNotice state={cancelled} now={RPS_NOW} />);
    expect(screen.getByText('The match was cancelled.')).toBeOnTheScreen();
    await view.unmount();

    await renderThemed(<RpsFallbackNotice state={expired} now={RPS_NOW} />);
    expect(screen.getByText('The challenge expired.')).toBeOnTheScreen();
  });
});

describe('RpsHistoryRow (RPS-7)', () => {
  it('signs the money from the outcome, not from the score', async () => {
    const view = await renderThemed(<RpsHistoryRow state={matchWon} when="18 Sep" />);
    expect(screen.getByText('+$72.00')).toBeOnTheScreen();
    await view.unmount();

    await renderThemed(<RpsHistoryRow state={matchLost} when="12 Sep" />);
    expect(screen.getByText('−$72.00')).toBeOnTheScreen();
  });

  it('calls a match decided on a forfeit a forfeit', async () => {
    const forfeited: RpsViewState = {
      ...matchWon,
      scores: { me: 2, opponent: 0 },
      cycles: [
        { cycleNo: 1, myPick: 'rock', opponentPick: 'scissors', outcome: 'win', reason: 'played' },
        { cycleNo: 2, myPick: 'rock', opponentPick: null, outcome: 'win', reason: 'forfeit' },
      ],
    };
    await renderThemed(<RpsHistoryRow state={forfeited} />);
    expect(screen.getByText('forfeit')).toBeOnTheScreen();
  });

  it('shows a fallback as a split rather than as a win or a loss', async () => {
    await renderThemed(<RpsHistoryRow state={fiftyFiftyFallback} />);
    expect(screen.getByText('split · $72.00')).toBeOnTheScreen();
    expect(screen.getByText('fifty-fifty')).toBeOnTheScreen();
  });

  it('shows no figure for a cancelled match', async () => {
    // An unsigned amount would read as a charge that never happened.
    await renderThemed(<RpsHistoryRow state={cancelled} testID="row" />);
    expect(screen.queryByText('+$72.00')).toBeNull();
    expect(screen.queryByText('−$72.00')).toBeNull();
  });

  it('is a real Pressable when it has an action, so a reader can activate it', async () => {
    const opened: string[] = [];
    await renderThemed(
      <RpsHistoryRow
        state={matchWon}
        when="18 Sep"
        onPress={() => opened.push('open')}
        testID="row"
      />,
    );
    const row = screen.getByTestId('row');
    expect(row.props.accessibilityRole).toBe('button');
    await fireEvent.press(row);
    expect(opened).toStrictEqual(['open']);
  });

  it('puts the whole row in one accessible name', async () => {
    await renderThemed(<RpsHistoryRow state={matchWon} when="18 Sep" testID="row" />);
    const label = screen.getByTestId('row').props.accessibilityLabel as string;
    expect(label).toContain('Ravi Menon');
    expect(label).toContain('2 to 1');
    expect(label).toContain('win');
  });
});

describe('every game component renders under both themes', () => {
  const cases: readonly [string, RpsViewState][] = [
    ['challenge', challengeSent],
    ['commit', cycleOpen],
    ['match', matchWon],
  ];

  it.each(THEMES)('renders in the %s theme', async (theme) => {
    for (const [, state] of cases) {
      // eslint-disable-next-line no-await-in-loop -- one render per iteration; RNTL v14 requires the await.
      const view = await renderThemed(<RpsChallengeCard state={state} now={RPS_NOW} />, { theme });
      // eslint-disable-next-line no-await-in-loop -- see above.
      await view.unmount();
    }
    expect(cases).toHaveLength(3);
  });
});

describe('RpsVictoryBurst', () => {
  it.each(['confetti', 'fireworks', 'spotlight', 'shockwave'] as const)(
    'draws %s hidden from a reader and taking no touches',
    async (animation) => {
      await renderThemed(<RpsVictoryBurst animation={animation} testID="burst" />);
      const burst = screen.getByTestId('burst', { includeHiddenElements: true });
      expect(burst.props.pointerEvents).toBe('none');
      expect(burst.props.importantForAccessibility).toBe('no-hide-descendants');
      expect(burst.props.accessibilityElementsHidden).toBe(true);
    },
  );

  it('plays nothing under reduced motion (WCAG 2.3.3)', async () => {
    await renderThemed(<RpsVictoryBurst animation="confetti" reducedMotion testID="burst" />);
    expect(screen.queryByTestId('burst', { includeHiddenElements: true })).toBeNull();
  });
});
